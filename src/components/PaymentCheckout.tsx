import { useState, useEffect, useContext, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Input } from './ui/input';
import { Loader2, CreditCard, Edit } from 'lucide-react';
import { UserContext } from '../App';
import { createClient } from '../utils/supabase/client';
import { useNotification } from './notifications/NotificationContext';
import { buildApiUrl, extractApiErrorCode, extractApiErrorMessage } from '../utils/apiClient';
import { privateClass } from '../utils/analytics/privacy';
import { readSession } from '../utils/authErrors';
import { fetchProfileForSession, PROFILE_FETCH_TIMEOUT_MS } from '../utils/fetchProfile';
import { useFunnelLogout } from '../hooks/useFunnelLogout';
import { AuthDegradedNotice } from './AuthDegradedNotice';
import { SuspendedNotice } from './SuspendedNotice';
import {
  ACCOUNT_SUSPENDED,
  ALREADY_ACTIVE_MESSAGE,
  PAYMENT_PENDING_ACTIVATION,
  REFERRAL_CODE_NOT_APPLICABLE_MESSAGE,
  REFERRAL_CODE_SELF_MESSAGE,
  REFERRAL_CYCLE,
  RENEWAL_MODE_REQUIRED,
} from '@contract';
import {
  freshCodeHint,
  freshCodePlaceholder,
  freshReferrerSentence,
  hasFreshAssets,
} from '../utils/freshRenewalCopy';
import { normalizeReferralCode } from '../utils/referralCode';
import { formatTwDate, subscriptionLastDay, twDayOf, twDayPlusDays } from '../utils/twDate';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './ui/alert-dialog';
import {
  isCheckoutBlockedBySuspension,
  resolveCheckoutPageRedirect,
  isProfileComplete,
  isRegistrationLocked,
} from '../utils/registrationFlow';
import { useSubscription } from '../hooks/useSubscription';
import { useCheckoutAttempt } from '../hooks/useCheckoutAttempt';
import { useRetryFocus } from '../hooks/useRetryFocus';
import { LoadErrorCallout } from './common/LoadErrorCallout';
import { StatusCallout, statusCalloutVariants } from './ui/status-callout';
import { cn } from './ui/utils';
import { BreakableEmail } from './common/BreakableEmail';
import { LINE_OFFICIAL_ACCOUNT_HANDLE, PROFILE_LOCKED_FIELDS } from '../utils/constants';

/** 按過付款、沒完成又回到這頁時的提示：兩組問答放同一框（業主 2026-12-24）。 */
function UnfinishedPaymentHelp() {
  return (
    <div className={cn(statusCalloutVariants({ variant: 'warning' }), 'block space-y-3')}>
      <div className="space-y-1">
        <p className="font-medium">付款頁沒有打開嗎？</p>
        <p className="text-sm">請換另一個網路（Wi-Fi 或行動網路），再重新付款。</p>
      </div>
      <div className="space-y-1 border-t border-warning-border pt-3">
        <p className="font-medium">付款沒有成功嗎？</p>
        <p className="text-sm">
          請先不要再付款，聯絡 LINE 官方帳號 {LINE_OFFICIAL_ACCOUNT_HANDLE}。
        </p>
      </div>
    </div>
  );
}

export function PaymentCheckout() {
  console.log('PaymentCheckout: Component rendering');

  const [isLoading, setIsLoading] = useState(false);
  const [isCheckingUser, setIsCheckingUser] = useState(true);
  // 冷載入 /profile 暫時讀不到（T1-B §2.6）：停在本頁顯示重試外框，不踢去登入頁。
  const [profileUnavailable, setProfileUnavailable] = useState(false);
  const [profileFailedAgain, setProfileFailedAgain] = useState(false);
  const [profileReloadKey, setProfileReloadKey] = useState(0);
  // W5-5：停權者不得付款。API 的 profile、localStorage 分支的背景 /profile、或送單的 403
  // ACCOUNT_SUSPENDED 任一確認停權就切到停權說明；背景確認回來前付款鈕先停用。
  const [suspended, setSuspended] = useState(false);
  const [suspensionPending, setSuspensionPending] = useState(false);
  const [pendingUser, setPendingUser] = useState<any>(null);
  const [referrerInfo, setReferrerInfo] = useState<{ name: string; code: string } | null>(null);
  const [isLoadingReferrer, setIsLoadingReferrer] = useState(false);
  const [isButtonLocked, setIsButtonLocked] = useState(false); // ✅ 新增：按鈕鎖定狀態
  const [lockCountdown, setLockCountdown] = useState(0); // ✅ 新增：倒計時秒數
  // ✅ 過期會員續費雙模式（見 migration 0008）：extend=續約接續原效期；
  //    fresh=新約從付款日起算、可換新推薦人。null 表示尚未選擇。
  const [renewalMode, setRenewalMode] = useState<'extend' | 'fresh' | null>(null);
  const [newReferralCode, setNewReferralCode] = useState('');
  // invalid＝後端明確說查無此碼；unavailable＝暫時查不到（限流、5xx、網路），
  // 碼本身可能是對的——兩者分開說（ui-ux §6），免得使用者改掉正確的碼。
  const [newCodeStatus, setNewCodeStatus] = useState<
    'idle' | 'checking' | 'valid' | 'invalid' | 'unavailable'
  >('idle');
  const [newReferrerName, setNewReferrerName] = useState<string | null>(null);
  const [newCodeUnavailableMessage, setNewCodeUnavailableMessage] = useState<string | null>(null);
  // S6：後端回 REFERRAL_CYCLE 時，欄位錯誤改說成環的原因（不是「不存在或已失效」）。
  const [newCodeInvalidMessage, setNewCodeInvalidMessage] = useState<string | null>(null);
  // W5-54：localStorage 分支背景 /profile 讀不到——不擋付款，只顯示可重試的提示。
  const [serverProfileUnconfirmed, setServerProfileUnconfirmed] = useState(false);
  const profileRetry = useRetryFocus({
    loading: suspensionPending,
    failed: serverProfileUnconfirmed,
  });
  const newCodeInputRef = useRef<HTMLInputElement>(null);
  // 新碼驗證的序號：改碼或重驗後，舊請求的回應不得寫回狀態（P2-a）。
  const newCodeSeq = useRef(0);
  const renewalSectionRef = useRef<HTMLDivElement>(null);
  // S6：送單被拒後的內嵌狀態（toast 會消失，這些要留在畫面上）。
  //   modeUpdated：RENEWAL_MODE_REQUIRED 後重抓到續費身分，請使用者選模式
  //   modeRetry：重抓失敗；modeContact：重抓成功仍判不出續費（無限 400 的出口）
  //   paidPendingNoTrade：409 已付款待開通卻沒有單號（契約錯誤），交客服、不導向
  const [checkoutNotice, setCheckoutNotice] = useState<
    'modeUpdated' | 'modeRetry' | 'modeContact' | 'paidPendingNoTrade' | null
  >(null);
  // 續約者的個資極少變動：預設摺疊成一行摘要，點開才看明細（首購維持全展開）。
  const [profileExpanded, setProfileExpanded] = useState(false);

  // 付款嘗試只認目前登入的會員（session 的 uid）；讀到 session 前是 null，不判斷。
  const [accountId, setAccountId] = useState<string | null>(null);
  const { hasUnfinishedAttempt, beginAttempt } = useCheckoutAttempt(accountId);

  const { setUser, ingestProfile } = useContext(UserContext);
  const funnelLogout = useFunnelLogout();
  const navigate = useNavigate();
  const { showToast } = useNotification();
  const supabase = createClient();
  // renewal 契約（AC-2/A14/A16/AC-17）的單一來源。本頁是獨立路由，
  // 不與 MemberDashboard/RewardDashboard 同屏，單例限制不成立。
  // 四狀態判準（plan §4）：載入中 ≠ 初次抓取失敗 ≠ 背景重整失敗，
  // 分別靠 isLoading 與 lastFetchFailed 區分，不得只看 renewal 是否為 null。
  const {
    subscriptionData,
    isLoading: isRenewalInfoLoading,
    lastFetchFailed: renewalFetchFailed,
    refresh: refreshSubscription,
  } = useSubscription();
  const renewal = subscriptionData?.renewal ?? null;
  const hasPendingWithdrawal = subscriptionData?.hasPendingWithdrawal ?? false;

  // 付過補繳的人背景重抓失敗：畫面上的進度可能已過期，要明講（下方警示與付款提示框共用）。
  const showStaleBackfillNotice = !!renewal?.hasPaidAnyBackfill && renewalFetchFailed;

  // 付款提示框：有未完成的嘗試才顯示。畫面上已有其他提示時讓位，免得與「付款已完成，開通處理中」
  // 互相矛盾；確認會員狀態期間也先不出（可能已付款、即將導走）。
  const hasOtherNotice =
    checkoutNotice !== null ||
    suspensionPending ||
    serverProfileUnconfirmed ||
    (!!pendingUser?.subscriptionEndDate && (!renewal || showStaleBackfillNotice));
  const showUnfinishedNotice = hasUnfinishedAttempt && !hasOtherNotice;

  // ✅ 新增：定期檢查用戶狀態（每 5 秒）
  useEffect(() => {
    if (!pendingUser) return;

    const checkUserStatus = async () => {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (!session) return;

        // 輪詢要的是「此刻」的資料：force 不合併到進行中的請求。
        const result = await fetchProfileForSession(session, { force: true });

        if (result.kind === 'ok') {
          const profile = result.profile;

          // 導向決策收斂到單一純函式（見 registrationFlow.ts）。輪詢時只在乎
          // 兩件事：會籍轉為 active（→ dashboard）、付款開通中（→ 結果頁）；
          // 其餘（含過期續約、step 0）留在原地由主流程處理，不在輪詢中彈跳。
          const redirect = resolveCheckoutPageRedirect(profile);
          if (redirect === '/dashboard') {
            console.log('PaymentCheckout: 會籍已生效，跳轉到 dashboard');
            showToast('註冊完成！正在跳轉...', 'success');
            // 先寫進 context：守衛讀的是 context，不是剛抓到的 profile（R6 P1-1）。
            ingestProfile?.(profile);
            setTimeout(() => {
              navigate('/dashboard', { replace: true });
            }, 1500);
          } else if (redirect?.startsWith('/payment/result')) {
            console.log('PaymentCheckout: 用戶已付款，跳轉到結果頁');
            navigate(redirect, { replace: true });
          }
        }
      } catch (error) {
        console.error('檢查用戶狀態失敗:', error);
      }
    };

    // ✅ 每 5 秒檢查一次
    const intervalId = setInterval(checkUserStatus, 5000);

    // 組件卸載時清除
    return () => clearInterval(intervalId);
  }, [pendingUser, navigate, showToast, supabase, ingestProfile]);

  // localStorage 分支的背景 /profile（W5-5 停權確認；S6 擴大成以伺服器資料重判身分，W5-54）。
  // 讀不到不擋付款（後端 prepare 兜底），但顯示「暫時無法確認會員狀態」＋只重發這支的重試。
  const confirmServerProfile = (
    session: Parameters<typeof fetchProfileForSession>[0],
    snapshotHasEndDate: boolean,
  ) => {
    setSuspensionPending(true);
    setServerProfileUnconfirmed(false);
    // force：要的是「此刻」的停權狀態，不併進別處沒逾時的在飛請求（否則可能永不回來、鈕永遠停用）。
    return fetchProfileForSession(session, { force: true, timeoutMs: PROFILE_FETCH_TIMEOUT_MS })
      .then((result) => {
        if (result.kind !== 'ok') {
          setServerProfileUnconfirmed(true);
          return;
        }
        const profile = result.profile;
        if (isCheckoutBlockedBySuspension(profile)) {
          setSuspended(true);
          return;
        }
        // 快照只當首繪（S6，pay P1-1）：已是會員、已付款開通中 → 照 API 分支導走；
        // 伺服器說是曾訂閱者而快照不是 → 換成伺服器資料，切成續約／新約雙模式。
        if (
          profile.accountStatus === 'active' ||
          (profile.paidAwaitingActivation && profile.lastTradeNo)
        ) {
          const redirect = resolveCheckoutPageRedirect(profile);
          if (redirect) {
            // 導 /dashboard 前先寫進 context，否則守衛讀到舊的 expired 又導回本頁（R6 P1-1）。
            if (redirect === '/dashboard') ingestProfile?.(profile);
            navigate(redirect, { replace: true });
          }
          return;
        }
        if (profile.subscriptionEndDate && !snapshotHasEndDate) {
          setPendingUser((prev: any) => ({ ...prev, ...profile }));
        }
      })
      .catch(() => setServerProfileUnconfirmed(true))
      .finally(() => setSuspensionPending(false));
  };

  const retryServerProfile = async () => {
    const { session } = await readSession(supabase.auth);
    if (!session) {
      setServerProfileUnconfirmed(true);
      return;
    }
    await confirmServerProfile(session, !!pendingUser?.subscriptionEndDate);
  };

  // 檢查是否有待付款的用戶資料
  useEffect(() => {
    const checkPendingUser = async () => {
      setIsCheckingUser(true);

      // 1. 先檢查 localStorage
      const pendingUserData = localStorage.getItem('pendingUser');

      // 2. 如果 localStorage 沒有，從數據庫讀取
      if (!pendingUserData) {
        console.log('PaymentCheckout: No pendingUser in localStorage, fetching from API');

        const { session, unavailable } = await readSession(supabase.auth);
        if (!session && unavailable) {
          // Auth 暫時讀不到 session 不是「未登入」：停在本頁讓人重試，不導 /login。
          setProfileFailedAgain(profileReloadKey > 0);
          setProfileUnavailable(true);
          setIsCheckingUser(false);
          return;
        }
        if (!session) {
          console.log('PaymentCheckout: No session, redirecting to login');
          navigate('/login', { replace: true });
          return;
        }
        setAccountId(session.user?.id ?? null);

        try {
          const result = await fetchProfileForSession(session, {
            timeoutMs: PROFILE_FETCH_TIMEOUT_MS,
          });

          if (result.kind === 'transient') {
            // 暫時性故障不是「未登入」：停在本頁讓人重試（401／404 才導登入頁）。
            setProfileFailedAgain(profileReloadKey > 0);
            setProfileUnavailable(true);
            setIsCheckingUser(false);
            return;
          }

          if (result.kind === 'ok') {
            setProfileUnavailable(false);
            const profile = result.profile;
            console.log('PaymentCheckout: Profile loaded from API:', profile);

            // 導向決策收斂到單一純函式（見 registrationFlow.ts）：
            // active → dashboard；付款開通中 → 結果頁；step 0 → 完善資料頁；
            // 其餘（step 1 首購 / step 2 付款失敗重試 / 過期續約）留在結帳頁。
            // 特意不擋 expired，避免守衛↔結帳的無限循環。
            const redirect = resolveCheckoutPageRedirect(profile);
            if (redirect) {
              console.log('PaymentCheckout: Redirecting to', redirect);
              // 資料未填齊而被導回完善資料頁時，先說一句原因再帶過去——避免
              // 使用者看到畫面「無故」跳走，不知道自己被要求先補資料。
              if (redirect === '/auth/complete-profile') {
                showToast('請先完成個人資料', 'info');
              }
              if (redirect === '/dashboard') ingestProfile?.(profile);
              navigate(redirect, { replace: true });
              return;
            }

            console.log('PaymentCheckout: User can pay (first payment or renewal), using API data');
            setPendingUser(profile);
            setSuspended(isCheckoutBlockedBySuspension(profile));
            setIsCheckingUser(false);
            return;
          } else {
            console.error('PaymentCheckout: Failed to load profile:', result.kind);
            // 先清 context 的 user：否則 AuthPage 的「已登入自動導向」立刻把人導回會員中心，
            // 帳號資料異常（404）的說明永遠看不到（#488 審查）。
            setUser(null);
            navigate('/login', { replace: true });
            return;
          }
        } catch (error) {
          console.error('PaymentCheckout: Error loading profile:', error);
          setProfileFailedAgain(profileReloadKey > 0);
          setProfileUnavailable(true);
          setIsCheckingUser(false);
          return;
        }
      }

      // 4. 如果 localStorage 有 pendingUser，正常使用
      try {
        const userData = JSON.parse(pendingUserData);

        // render 層第二道防線（與 API 分支的 resolveCheckoutPageRedirect、
        // App.tsx 啟動守衛同源，都用 isProfileComplete 這唯一定義）：即使繞過
        // 路由守衛、直接帶著 localStorage 的快取資料進到本頁，只要基本資料
        // 沒填齊就一律導回完善資料頁，不讓「空白的註冊資訊確認」被 render 出來。
        // localStorage 分支原本完全不做完整度檢查，是空白結帳頁事故僅存的破口。
        if (!isProfileComplete(userData)) {
          showToast('請先完成個人資料', 'info');
          localStorage.removeItem('pendingUser');
          navigate('/auth/complete-profile', { replace: true });
          return;
        }

        setPendingUser(userData);

        // 驗證 session 是否有效
        const { session, unavailable } = await readSession(supabase.auth);
        if (!session && unavailable) {
          // 暫時讀不到 session：保留 pendingUser，停在本頁讓人重試。
          setProfileFailedAgain(profileReloadKey > 0);
          setProfileUnavailable(true);
          return;
        }
        if (!session) {
          showToast('登入狀態已過期，請重新登入', 'error');
          localStorage.removeItem('pendingUser');
          setTimeout(() => {
            navigate('/login', { replace: true });
          }, 500);
          return;
        }
        setAccountId(session.user?.id ?? null);
        // 快照沒有停權欄位（W5-5）：背景以 /profile 確認，回來前付款鈕停用；
        // 暫時讀不到就不擋（後端 prepare 的 403 兜底）。
        confirmServerProfile(session, !!userData.subscriptionEndDate);
      } catch (error) {
        console.error('PaymentCheckout: Error parsing pendingUser:', error);
        localStorage.removeItem('pendingUser');
        navigate('/auth/complete-profile', { replace: true });
      } finally {
        setIsCheckingUser(false);
      }
    };

    checkPendingUser();
    // 首次加載執行；degraded 外框按「重試」時以 profileReloadKey 重跑。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileReloadKey]);

  // ✅ 獲取推薦人資訊
  useEffect(() => {
    const fetchReferrerInfo = async () => {
      // 自動綁定（預設推薦人）不查也不顯示——只擋渲染擋不住網路層：
      // 回應本體含推薦人真名，Network 面板完整可見。早退與 :591 的
      // 渲染條件必須用同一個旗標。
      if (!pendingUser?.referredByCode || pendingUser.isAutoReferral) {
        return;
      }

      // ✅ 優先使用 pendingUser 中已存儲的推薦人姓名
      if (pendingUser.referrerName) {
        console.log('PaymentCheckout: Using cached referrer name:', pendingUser.referrerName);
        setReferrerInfo({
          name: pendingUser.referrerName,
          code: pendingUser.referredByCode,
        });
        return;
      }

      // ✅ 如果沒有緩存，才發送請求
      setIsLoadingReferrer(true);

      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();

        if (!session) {
          console.log('PaymentCheckout: No session, skip fetching referrer info');
          return;
        }

        console.log(
          `PaymentCheckout: Fetching referrer info for code: ${pendingUser.referredByCode}`,
        );

        const response = await fetch(
          buildApiUrl(`/referrals/validate/${pendingUser.referredByCode}`),
          {
            headers: {
              Authorization: `Bearer ${session.access_token}`,
            },
          },
        );

        if (response.ok) {
          const result = await response.json();

          if (result.valid && result.referrer) {
            console.log('PaymentCheckout: Referrer info loaded:', result.referrer);
            setReferrerInfo({
              name: result.referrer.userName,
              code: pendingUser.referredByCode,
            });
          } else {
            console.log('PaymentCheckout: Referral code invalid or expired');
          }
        } else {
          console.error('PaymentCheckout: Failed to fetch referrer info, status:', response.status);
        }
      } catch (error) {
        console.error('PaymentCheckout: Error fetching referrer info:', error);
      } finally {
        setIsLoadingReferrer(false);
      }
    };

    fetchReferrerInfo();
  }, [pendingUser]);

  // ✅ 新增：管理按鈕鎖定倒計時
  useEffect(() => {
    if (lockCountdown > 0) {
      const timer = setTimeout(() => {
        setLockCountdown(lockCountdown - 1);
      }, 1000);

      return () => clearTimeout(timer);
    } else if (lockCountdown === 0 && isButtonLocked) {
      setIsButtonLocked(false);
    }
  }, [lockCountdown, isButtonLocked]);

  // ✅ 續費身分判斷：曾有訂閱（subscriptionEndDate 存在）且此刻不是有效
  //    會員（有效會員在進入本頁時已被彈去 dashboard）→ 這是過期續費。
  const isRenewal = !!pendingUser?.subscriptionEndDate;
  // 註冊已完成 → 身分資料與推薦人已鎖定（判準見 isRegistrationLocked）。不顯示
  // 「編輯」，免得邀請使用者做一件必定失敗的事。
  const isProfileLocked = !!pendingUser && isRegistrationLocked(pendingUser);
  // 補繳制（A1）：續約永遠可選，不因過期多久而消失——canExtend 已拆除。
  // 日期與補繳數字一律吃契約 renewal 值（AC-2）：pendingUser 走 localStorage
  // 快取，補繳中途不會更新，用它自算會把付款前的舊效期顯示出來。
  // renewal 尚未載入（AC-17）時不預選，兩個選項一併停用。
  useEffect(() => {
    if (isRenewal && renewalMode === null && renewal) {
      setRenewalMode('extend');
    }
  }, [isRenewal, renewalMode, renewal]);

  // 已過期時長顯示：25 → 「2 年 1 個月」、3 → 「3 個月」。
  const formatExpiredMonths = (months: number) => {
    const years = Math.floor(months / 12);
    const rest = months % 12;
    if (years === 0) return `${rest} 個月`;
    return rest === 0 ? `${years} 年` : `${years} 年 ${rest} 個月`;
  };

  // W5-7（S6）：新約一律二次確認——就算沒有可清空的資產，推薦關係也會變。renewal 尚未
  // 載入時走不到這裡（AC-17 先擋），所以框內一定有資產數字可唸。
  const [freshConfirmOpen, setFreshConfirmOpen] = useState(false);
  const needsFreshConfirm = renewalMode === 'fresh' && !!renewal;
  const freshHasAssets = !!renewal && hasFreshAssets(renewal);
  const freshDefaultAvailable = renewal?.freshDefaultReferrerAvailable;
  const freshDefaultIsCurrent = renewal?.freshDefaultReferrerIsCurrent;
  const freshReferrerLine = freshReferrerSentence({
    code: newReferralCode,
    codeStatus: newCodeStatus,
    referrerName: newReferrerName,
    currentCode: pendingUser?.referredByCode ?? null,
    isAutoReferral: !!pendingUser?.isAutoReferral,
    defaultAvailable: freshDefaultAvailable,
    defaultIsCurrent: freshDefaultIsCurrent,
  });
  // 目前實際效期迄日 = 下一筆起算日的前一天（補繳進度與確認警語共用）。
  // 不用「迄日 − 1 年」反推：迄日落在 02-29 時會少一天。
  const paidUpToDay = renewal ? twDayPlusDays(renewal.extendAnchorDate, -1) : null;
  // AC-2：新約的具體效期迄日（今天起算一年）。鏡射 SQL 的前端預覽，
  // 實際寫入值仍出自 process_successful_payment。
  const freshLastDay = subscriptionLastDay(twDayOf(new Date()));

  // ✅ 新約換推薦人：即時驗證新推薦碼並顯示推薦人姓名。回傳這次的結果，
  //    讓付款鈕在「暫時無法驗證」時拿來當重試用（state 要到下次 render 才更新）。
  type NewCodeResult = 'idle' | 'valid' | 'invalid' | 'unavailable';
  const handleValidateNewCode = async (code: string): Promise<NewCodeResult> => {
    const trimmed = code.trim();
    if (!trimmed) {
      setNewCodeStatus('idle');
      setNewReferrerName(null);
      return 'idle';
    }
    setNewCodeStatus('checking');
    const seq = ++newCodeSeq.current;
    const stale = () => seq !== newCodeSeq.current;
    // 只有 429（限流）採用後端訊息；5xx、網路錯誤的技術字眼（例「服務暫時無法
    // 使用」）不外露，一律顯示預設的「暫時無法驗證，請稍後再試」。
    const markUnavailable = (message: unknown): NewCodeResult => {
      setNewCodeStatus('unavailable');
      setNewCodeUnavailableMessage(typeof message === 'string' && message ? message : null);
      setNewReferrerName(null);
      return 'unavailable';
    };
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (stale()) return 'idle';
      if (!session) return markUnavailable(null);
      const response = await fetch(buildApiUrl(`/referrals/validate/${trimmed}`), {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const result = await response.json().catch(() => null);
      if (stale()) return 'idle';
      if (response.ok && result?.valid && result.referrer) {
        setNewCodeStatus('valid');
        setNewReferrerName(result.referrer.userName);
        return 'valid';
      }
      if (response.ok && result?.valid === false) {
        setNewCodeStatus('invalid');
        setNewReferrerName(null);
        // 200 的 valid:false 只有三種文案（空碼、查無、自己的碼），都可直接顯示（R6 P2-2）。
        setNewCodeInvalidMessage(extractApiErrorMessage(result, '') || null);
        return 'invalid';
      }
      // 429、401、5xx：暫時查不到，不是碼無效。
      return markUnavailable(response.status === 429 ? result?.error?.message : null);
    } catch {
      return stale() ? 'idle' : markUnavailable(null);
    }
  };

  // ✅ 新增：PayUni 續期收款付款
  const handlePayUniPayment = async () => {
    if (!pendingUser) {
      showToast('用戶資料不存在，請重新註冊', 'error');
      navigate('/auth/complete-profile');
      return;
    }

    // ✅ 動作層防線：基本資料未填齊時不得送單付款。與按鈕的 disabled 條件同源，
    //    防止「空白的註冊資訊確認」頁仍能按下付款、產生一筆無姓名/身分證的髒單
    //    （空白結帳頁事故裡使用者正是對著空欄位按了兩次付款）。
    if (!isProfileComplete(pendingUser)) {
      showToast('請先完成個人資料再付款', 'warning');
      navigate('/auth/complete-profile');
      return;
    }

    // ✅ 檢查按鈕是否被鎖定
    if (isButtonLocked) {
      showToast(`請稍候 ${lockCountdown} 秒後再試`, 'warning');
      return;
    }

    // AC-17：續費者在 renewal 契約載入前不得送單——renewalMode 還是 null
    // 時後端會把這筆當首購語意（null=fresh 起算）處理，且 fresh 的清空
    // 揭露（A14）也還沒給使用者看過。
    if (isRenewal && (!renewal || !renewalMode)) {
      showToast('續約資訊尚未載入，請稍後再試', 'warning');
      return;
    }

    // ✅ 續費模式檢查：新約填了推薦碼就必須先驗證通過，避免帶著無效碼
    //    送出（後端也會擋，這裡先給友善提示）。
    if (
      isRenewal &&
      renewalMode === 'fresh' &&
      newReferralCode.trim() &&
      newCodeStatus !== 'valid'
    ) {
      if (newCodeStatus === 'unavailable') {
        // 暫時查不到時，按付款就是重試（不必再點進輸入框）。重驗通過也**不在這次
        // 點擊送單**：submitPayment 讀的是這次 render 的 newCodeStatus（仍是
        // unavailable），會漏帶新推薦碼、新約變成沒有推薦人。先亮出推薦人，
        // 請使用者確認後再按一次。
        const retried = await handleValidateNewCode(newReferralCode);
        showToast(
          retried === 'valid'
            ? '推薦碼已驗證，請確認推薦人後再按付款'
            : retried === 'unavailable'
              ? '推薦碼暫時無法驗證，請稍後再試'
              : '推薦碼尚未驗證通過，請確認後再送出',
          retried === 'valid' ? 'info' : 'warning',
        );
        return;
      }
      showToast('推薦碼尚未驗證通過，請確認後再送出', 'warning');
      return;
    }

    // AC-15：順序是「卡片內揭露（A14）→ 付款時確認」——切換選項不彈窗，
    // 按下付款且屬需確認情境時才彈，未確認絕不送單。
    if (needsFreshConfirm) {
      setFreshConfirmOpen(true);
      return;
    }

    await submitPayment();
  };

  // RENEWAL_MODE_REQUIRED 之後：以伺服器資料重判續費身分（S6，pay P1-1 前端）。
  const reloadRenewalIdentity = async (session: { access_token: string }) => {
    const result = await fetchProfileForSession(session as any, {
      force: true,
      timeoutMs: PROFILE_FETCH_TIMEOUT_MS,
    }).catch(() => null);
    if (!result || result.kind !== 'ok') {
      setCheckoutNotice('modeRetry');
      return;
    }
    if (!result.profile.subscriptionEndDate) {
      setCheckoutNotice('modeContact');
      return;
    }
    setPendingUser((prev: any) => ({ ...prev, ...result.profile }));
    setCheckoutNotice('modeUpdated');
    refreshSubscription?.();
    requestAnimationFrame(() => {
      renewalSectionRef.current?.scrollIntoView?.({ block: 'start' });
      renewalSectionRef.current?.focus();
    });
  };

  const retryRenewalIdentity = async () => {
    const { session } = await readSession(supabase.auth);
    if (session) await reloadRenewalIdentity(session);
  };

  // 真正送單（/payuni/prepare → PayUni 表單跳轉）。守衛都在呼叫端；
  // AC-15 的確認對話框確認後也直接走這裡。
  const submitPayment = async () => {
    try {
      setIsLoading(true);

      const { session, unavailable } = await readSession(supabase.auth);
      if (!session && unavailable) {
        showToast('暫時無法確認登入狀態，請稍後再試', 'error');
        return;
      }
      if (!session) {
        showToast('登入已過期，請重新登入', 'error');
        navigate('/login');
        return;
      }

      // ✅ 呼叫後端 API 準備訂單。registrationStep 會在這筆 pending 訂單
      // 建立後自動變成 2（由 payment_orders 即時算出，不需要另外寫入）。
      // 過期續費時帶上使用者選的模式；首次付款不帶 body（後端視同 fresh）。
      const response = await fetch(buildApiUrl('/payuni/prepare'), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          'Content-Type': 'application/json',
        },
        ...(isRenewal && renewalMode
          ? {
              body: JSON.stringify({
                renewalMode,
                ...(renewalMode === 'fresh' && newReferralCode.trim() && newCodeStatus === 'valid'
                  ? { referredByCode: newReferralCode.trim() }
                  : {}),
              }),
            }
          : {}),
      });

      // 502／504 的 HTML 閘道頁不是 JSON：解析失敗當 null，下面落到友善文案。
      const result = await response.json().catch(() => null);

      // 快照過時、頁面上沒看到停權時的最後一道（W5-5）：切停權說明，不當一般錯誤。
      if (response.status === 403 && extractApiErrorCode(result) === ACCOUNT_SUSPENDED) {
        setSuspended(true);
        return;
      }

      // S6（pay P1-4）：已付款待開通——不再建單，導去開通中畫面；沒有單號是契約錯誤，交客服。
      if (response.status === 409 && extractApiErrorCode(result) === PAYMENT_PENDING_ACTIVATION) {
        if (typeof result?.lastTradeNo === 'string' && result.lastTradeNo) {
          showToast('付款已完成，開通處理中', 'info');
          navigate(`/payment/result?tradeNo=${encodeURIComponent(result.lastTradeNo)}`);
        } else {
          setCheckoutNotice('paidPendingNoTrade');
        }
        return;
      }

      // S6（pay P1-1）：曾訂閱者沒帶續費模式——快照過時。重抓會員資料切成雙模式。
      if (response.status === 400 && extractApiErrorCode(result) === RENEWAL_MODE_REQUIRED) {
        await reloadRenewalIdentity(session);
        return;
      }

      // S6（ref P0-2）：新推薦碼在自己的推薦網絡內——標在碼欄位（行動版要捲過去才看得到）。
      if (response.status === 400 && extractApiErrorCode(result) === REFERRAL_CYCLE) {
        setNewCodeStatus('invalid');
        setNewReferrerName(null);
        setNewCodeInvalidMessage(extractApiErrorMessage(result, '此推薦碼無法作為推薦人'));
        newCodeInputRef.current?.scrollIntoView?.({ block: 'center' });
        newCodeInputRef.current?.focus();
        return;
      }

      // 驗證之後才被判定不可用（自己的碼、推薦人被停權或碼失效）：比照 CompleteProfile，
      // 欄位改 invalid、清推薦人名、聚焦——不能留著「已驗證」讓使用者重按循環。
      if (response.status === 400 && !result?.success) {
        const rejected = extractApiErrorMessage(result, '');
        if (
          rejected === REFERRAL_CODE_NOT_APPLICABLE_MESSAGE ||
          rejected === REFERRAL_CODE_SELF_MESSAGE
        ) {
          setNewCodeStatus('invalid');
          setNewReferrerName(null);
          setNewCodeInvalidMessage(rejected);
          newCodeInputRef.current?.scrollIntoView?.({ block: 'center' });
          newCodeInputRef.current?.focus();
          return;
        }
        // 另一分頁已付完款，或建單 RPC 鎖內回 active：停在結帳頁、付款鈕仍可按沒有意義。
        // 強制重抓會員資料後導 /dashboard。
        if (rejected === ALREADY_ACTIVE_MESSAGE) {
          showToast(rejected, 'info');
          const fresh = await fetchProfileForSession(session as any, {
            force: true,
            timeoutMs: PROFILE_FETCH_TIMEOUT_MS,
          }).catch(() => null);
          // fetchProfileForSession 不寫 context：拿到 ok 要自己回灌，守衛才看得到 active（R6 P1-1）。
          if (fresh?.kind === 'ok') ingestProfile?.(fresh.profile);
          refreshSubscription?.();
          navigate('/dashboard', { replace: true });
          return;
        }
      }

      if (result?.success) {
        // ✅ 啟動15秒倒計時
        setIsButtonLocked(true);
        setLockCountdown(15);

        // 動態創建表單並提交到 PayUni
        const form = document.createElement('form');
        form.method = 'POST';
        form.action = result.data.apiUrl;

        const fields = {
          MerID: result.data.MerID,
          Version: result.data.Version,
          EncryptInfo: result.data.EncryptInfo,
          HashInfo: result.data.HashInfo,
        };

        Object.entries(fields).forEach(([name, value]) => {
          const input = document.createElement('input');
          input.type = 'hidden';
          input.name = name;
          input.value = value;
          form.appendChild(input);
        });

        document.body.appendChild(form);
        console.log('PaymentCheckout: Submitting form to PayUni:', result.data.mode);
        beginAttempt(session.user?.id, result.data.tradeNo);
        form.submit(); // 提交後會跳轉到 PayUni
      } else {
        showToast(
          result ? extractApiErrorMessage(result, '準備訂單失敗') : '暫時無法建立訂單，請稍後再試',
          'error',
        );
      }
    } catch (error: any) {
      console.error('PaymentCheckout: PayUni payment error:', error);
      showToast('暫時無法建立訂單，請稍後再試', 'error');
    } finally {
      setIsLoading(false);
    }
  };

  // 「稍後付款」按身分分流：
  // - 續費會員（isRenewal）是完整會員只是想先離開，絕不登出——導回首頁
  //   保留 session，之後點任何會員功能守衛會再把他帶回結帳頁。
  // - 首次註冊者維持登出：resolvePostLoginAction 會在 step 1/2 使用者
  //   下次登入時靜默導回結帳，漏斗接得回去；按鈕文字已明示「登出」。
  const handleCancel = async () => {
    if (isRenewal) {
      showToast('已保留您的登入，隨時可回來完成續費', 'info');
      navigate('/', { replace: true });
      return;
    }
    // 首購者：與頁首「登出」同一支（D2）——同一導向、同一 toast、同一清理。
    await funnelLogout.logout();
  };

  const handleEdit = async () => {
    try {
      console.log('PaymentCheckout: User clicked edit, resetting registration...');

      // 1. 保存當前資料到 pendingUser（供編輯頁面使用）
      localStorage.setItem('pendingUser', JSON.stringify(pendingUser));
      console.log('PaymentCheckout: Saved current data to pendingUser');

      // 2. 調用後端 API 重置 registrationStep 為 0
      const { session, unavailable } = await readSession(supabase.auth);

      if (!session && unavailable) {
        showToast('暫時無法確認登入狀態，請稍後再試', 'error');
        return;
      }
      if (!session) {
        showToast('登入狀態已過期，請重新登入', 'error');
        navigate('/login');
        return;
      }

      const response = await fetch(buildApiUrl('/auth/reset-registration'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => null);
        console.error('PaymentCheckout: Reset registration error:', errorData);
        throw new Error(extractApiErrorMessage(errorData, '重置註冊狀態失敗'));
      }

      console.log('PaymentCheckout: Registration step reset to 0');

      // 3. 導向填寫資料頁面，並以 location.state 明確帶上「編輯」意圖——
      //    CompleteProfile 的守衛看到 editing=true 就不會把資料已填齊的
      //    使用者立刻彈回結帳頁（本次修的 bug 根因）。
      showToast('您可以重新編輯註冊資料', 'info');
      navigate('/auth/complete-profile', { state: { editing: true } });
    } catch (error: any) {
      console.error('PaymentCheckout: Error during edit:', error);
      showToast(
        error instanceof TypeError
          ? '編輯失敗，請稍後再試'
          : error.message || '編輯失敗，請稍後再試',
        'error',
      );
    }
  };

  // 放在載入態之前：重試中外框不卸載（鈕換字、aria-disabled）。
  if (profileUnavailable) {
    return (
      <div className="max-w-md mx-auto mt-12">
        <AuthDegradedNotice
          onRetry={() => setProfileReloadKey((k) => k + 1)}
          onSignOut={funnelLogout.logout}
          isRetrying={isCheckingUser}
          failedAgain={profileFailedAgain}
        />
      </div>
    );
  }

  if (suspended) {
    // 出口依身分：首購者（註冊中）回首頁會再被導回結帳頁，給與頁首相同的「登出」；
    // 續費者是完整會員，給「回首頁」（W5-5，plan §4）。
    return (
      <div className="max-w-md mx-auto mt-12">
        <SuspendedNotice
          action={
            isRenewal ? (
              <Button asChild tone="secondary" className="w-full">
                <Link to="/">回首頁</Link>
              </Button>
            ) : (
              <Button
                type="button"
                tone="secondary"
                className="w-full"
                disabled={funnelLogout.isLoggingOut}
                onClick={() => void funnelLogout.logout()}
              >
                登出
              </Button>
            )
          }
        />
      </div>
    );
  }

  if (isCheckingUser) {
    return (
      <div className="max-w-md mx-auto mt-12">
        <Card>
          <CardHeader className="text-center">
            <Loader2 className="h-8 w-8 animate-spin mx-auto mb-4" />
            <CardTitle>載入中...</CardTitle>
          </CardHeader>
        </Card>
      </div>
    );
  }

  if (!pendingUser) {
    return (
      <div className="max-w-md mx-auto mt-12">
        <Card>
          <CardHeader className="text-center">
            <Loader2 className="h-8 w-8 animate-spin mx-auto mb-4" />
            <CardTitle>載入中...</CardTitle>
          </CardHeader>
        </Card>
      </div>
    );
  }

  return (
    <div className="max-w-md mx-auto mt-12">
      <Card>
        <CardHeader className="text-center">
          <div className="flex justify-center mb-4">
            <div className="h-16 w-16 rounded-full bg-primary/10 flex items-center justify-center">
              <CreditCard className="h-8 w-8 text-primary" />
            </div>
          </div>
          <CardTitle className="text-2xl">{isRenewal ? '續費會員' : '完成付款'}</CardTitle>
          {isRenewal && (
            <CardDescription>
              您的會籍已於{' '}
              {pendingUser.subscriptionEndDate && formatTwDate(pendingUser.subscriptionEndDate)}{' '}
              到期，請選擇續費方式
            </CardDescription>
          )}
        </CardHeader>
        <CardContent className="space-y-6">
          {/* 用戶資訊確認：續約者預設摺疊（個資極少變動、把第一屏讓給續費
              決策）；首購者維持全展開——那是他確認送單資料的主要時刻。 */}
          <div className="space-y-2 p-4 bg-muted rounded-lg">
            <div className="flex items-center justify-between">
              {isRenewal ? (
                <button
                  type="button"
                  className="flex-1 text-left"
                  onClick={() => setProfileExpanded((v) => !v)}
                  aria-expanded={profileExpanded}
                  data-testid="profile-summary-toggle"
                >
                  <h3 className="text-sm font-medium">
                    {pendingUser.name}
                    <span className="ml-2 font-normal text-muted-foreground">
                      {pendingUser.nationalId}
                    </span>
                  </h3>
                  <p className="text-xs text-muted-foreground underline underline-offset-2">
                    {profileExpanded ? '收合註冊資訊' : '查看註冊資訊'}
                  </p>
                </button>
              ) : (
                <h3 className="text-sm font-medium">註冊資訊確認</h3>
              )}
              {!isProfileLocked && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleEdit}
                  className="h-8 px-2"
                  data-testid="edit-profile-button"
                >
                  <Edit className="h-4 w-4 mr-1" />
                  編輯
                </Button>
              )}
            </div>
            {(!isRenewal || profileExpanded) && (
              <div className="space-y-1 text-sm text-muted-foreground">
                <p>姓名：{pendingUser.name}</p>
                <p>生日：{pendingUser.birthDate}</p>
                <p>身分字號：{pendingUser.nationalId}</p>
                <p>手機：{pendingUser.phone}</p>
                <p>
                  Email：
                  <BreakableEmail email={pendingUser.email} />
                </p>
                {pendingUser.referredByCode && !pendingUser.isAutoReferral && (
                  <>
                    <p>推薦碼：{pendingUser.referredByCode}</p>
                    {referrerInfo && (
                      <p>
                        推薦人：{referrerInfo.name}
                        {isLoadingReferrer && (
                          <Loader2 className="inline h-3 w-3 animate-spin ml-1" />
                        )}
                      </p>
                    )}
                  </>
                )}
                {isProfileLocked && (
                  <p className="pt-1" data-testid="profile-locked-note">
                    {PROFILE_LOCKED_FIELDS}如需變更，請透過 LINE 聯繫客服（
                    {LINE_OFFICIAL_ACCOUNT_HANDLE}）；續約選新約可更換推薦人
                  </p>
                )}
              </div>
            )}
          </div>

          {/* 續費模式選擇：續約（接續原效期，可補繳）/ 新約（重新起算，換推薦人、清空帳本） */}
          {isRenewal && (
            <div
              className="space-y-3 outline-none"
              data-testid="renewal-mode-section"
              ref={renewalSectionRef}
              tabIndex={-1}
            >
              <h3 className="text-sm font-medium">續費方式</h3>
              {checkoutNotice === 'modeUpdated' && (
                <StatusCallout variant="neutral" title="已更新您的會員資料，請選擇續約或新約" />
              )}

              {/* 載入中（plan §4 第 2 列）：還在抓不是錯誤，走 skeleton 而非
                  錯誤文案——沒有暖快取的續約者每次進頁都會先經過這裡。 */}
              {!renewal && isRenewalInfoLoading && (
                <div
                  className="p-3 bg-muted rounded-lg flex items-center gap-2"
                  data-testid="renewal-info-loading"
                >
                  <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                  <p className="text-sm text-muted-foreground">正在載入續約資訊…</p>
                </div>
              )}

              {/* AC-17（plan §4 第 3 列）：初次抓取失敗 → 兩個選項一併停用 + 重試 */}
              {!renewal && !isRenewalInfoLoading && (
                <div className="p-3 bg-muted rounded-lg space-y-2">
                  <p className="text-sm text-muted-foreground">
                    暫時無法載入續約資訊，請稍後重試。
                  </p>
                  <Button
                    tone="secondary"
                    size="sm"
                    onClick={() => refreshSubscription()}
                    data-testid="renewal-info-retry"
                  >
                    重新載入
                  </Button>
                </div>
              )}

              {/* plan §4 第 4 列：曾有資料、本次背景重整失敗。已付過補繳時
                  不得靜默降級——畫面上的進度可能已過期，明講並給重試。 */}
              {showStaleBackfillNotice && (
                <StatusCallout
                  data-testid="backfill-progress-stale"
                  variant="warning"
                  title="進度暫時無法讀取，以下顯示的可能是稍早的補繳進度。"
                  action={
                    <Button
                      tone="secondary"
                      container="warning"
                      size="sm"
                      onClick={() => refreshSubscription()}
                      data-testid="backfill-progress-refresh"
                    >
                      重新整理進度
                    </Button>
                  }
                />
              )}

              {/* 選項＝一個容器：標頭列可點選，選中才在容器內展開自己的
                  後果區塊（progressive disclosure）——揭露內容一條不減，
                  只是不再各自成卡疊在選項外面。 */}
              <div
                className={`rounded-lg border transition-colors ${
                  renewalMode === 'extend'
                    ? 'border-sel ring-1 ring-sel'
                    : 'border-border hover:border-sel/50'
                } ${!renewal ? 'opacity-50' : ''}`}
              >
                <button
                  type="button"
                  disabled={!renewal}
                  aria-pressed={renewalMode === 'extend'}
                  onClick={() => renewal && setRenewalMode('extend')}
                  className="w-full text-left p-4"
                  data-testid="renewal-mode-extend"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-medium">續約（接續原效期）</span>
                  </div>
                  <p className="text-sm text-muted-foreground mt-1">
                    保留原帳號脈絡，效期自 {renewal ? formatTwDate(renewal.extendAnchorDate) : '—'}{' '}
                    接續， 至 {renewal ? formatTwDate(renewal.extendEndDate) : '—'}
                  </p>
                </button>

                {renewalMode === 'extend' && renewal && (
                  <div className="px-4 pb-4 space-y-2">
                    {/* AC-2/A7：接續原效期的補繳揭露——總筆數、總額、補完到期日。
                        退化分支（plan §4：未付過且只差 1 筆 = 一般「剛過期」續約）
                        不出現「補繳」字樣，只講一筆與到期日；判準用 hasPaidAnyBackfill
                        ——已付 2 筆剩 1 筆的人同樣 count=1，用數值判斷會與進度卡打架。 */}
                    {renewal.backfillCount > 0 &&
                      (!renewal.hasPaidAnyBackfill && renewal.backfillCount === 1 ? (
                        <StatusCallout
                          data-testid="backfill-disclosure"
                          variant="warning"
                          title={`您的會籍已過期 ${formatExpiredMonths(renewal.expiredForMonths)}。`}
                          description={`接續原效期 NT$ 1,200，付款後效期至 ${formatTwDate(renewal.backfillFinalEndDate)}。`}
                        />
                      ) : (
                        <StatusCallout
                          data-testid="backfill-disclosure"
                          variant="warning"
                          title={
                            <>
                              您的會籍已過期 {formatExpiredMonths(renewal.expiredForMonths)}
                              ，接續原效期需補繳{' '}
                              <span className="font-bold">{renewal.backfillCount} 筆</span>， 共 NT${' '}
                              {renewal.backfillAmount.toLocaleString('en-US')}；補繳完成後效期至{' '}
                              {formatTwDate(renewal.backfillFinalEndDate)}。
                            </>
                          }
                          description="每筆 NT$ 1,200 需分次付款，每一筆都會立即入帳、不會重複扣款。"
                        />
                      ))}

                    {/* AC-7 前端面：本輪已付過補繳 → 顯示接續進度，回來就接得上
                        （plan §4 原文即「選項卡片內顯示」）。 */}
                    {renewal.hasPaidAnyBackfill && paidUpToDay && (
                      <StatusCallout
                        data-testid="backfill-progress"
                        variant="success"
                        title={
                          <>
                            已補至 {formatTwDate(paidUpToDay)}，還差{' '}
                            <span className="font-bold">{renewal.backfillCount} 筆</span>（NT${' '}
                            {renewal.backfillAmount.toLocaleString('en-US')}）即可恢復會籍。
                          </>
                        }
                      />
                    )}
                  </div>
                )}
              </div>

              <div
                className={`rounded-lg border transition-colors ${
                  renewalMode === 'fresh'
                    ? 'border-sel ring-1 ring-sel'
                    : 'border-border hover:border-sel/50'
                } ${!renewal || hasPendingWithdrawal ? 'opacity-50' : ''}`}
              >
                <button
                  type="button"
                  disabled={!renewal || hasPendingWithdrawal}
                  aria-disabled={!renewal || hasPendingWithdrawal}
                  aria-pressed={renewalMode === 'fresh'}
                  aria-describedby={hasPendingWithdrawal ? 'pending-withdrawal-note' : undefined}
                  onClick={() => renewal && !hasPendingWithdrawal && setRenewalMode('fresh')}
                  className="w-full text-left p-4"
                  data-testid="renewal-mode-fresh"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-medium">新約（重新起算）</span>
                  </div>
                  <p className="text-sm text-muted-foreground mt-1">
                    NT$ 1,200，效期自付款日起算一年（至 {formatTwDate(freshLastDay)}
                    ），可填寫新的推薦碼
                  </p>
                </button>

                {/* AC-14 前端面：審核中提領期間不可選新約（後端建單也會擋）。
                    只給查看進度的入口，不提供自助取消。id 供上方 fresh 按鈕的
                    aria-describedby 錨定——螢幕閱讀器聽得到停用原因。
                    停用原因必須在未選中時也可見，故不收進展開區。 */}
                {hasPendingWithdrawal && (
                  <div className="px-4 pb-4">
                    <div className="p-3 bg-muted rounded-lg space-y-1">
                      <p className="text-xs text-muted-foreground" id="pending-withdrawal-note">
                        您有一筆提領正在審核中，審核期間暫時無法選擇新約。請等待審核完成，或聯繫客服。
                      </p>
                      <button
                        type="button"
                        onClick={() => navigate('/rewards')}
                        className="text-xs underline underline-offset-2 hover:text-foreground"
                        data-testid="view-withdrawal-progress"
                      >
                        查看提領進度
                      </button>
                    </div>
                  </div>
                )}

                {renewalMode === 'fresh' && renewal && (
                  <div className="px-4 pb-4 space-y-2">
                    {/* A14：清空揭露——選新約前先看見將失去什麼（具體數字）。 */}
                    {(renewal.freshForfeitPoints > 0 || renewal.freshForfeitReferrals > 0) && (
                      <StatusCallout
                        data-testid="fresh-forfeit-disclosure"
                        variant="destructive"
                        title="選擇新約將清空目前累積："
                        // 只唸出非零的項目，避免「0 點」這種贅句。
                        description={
                          <>
                            {renewal.freshForfeitPoints > 0 && (
                              <>
                                可提領回饋{' '}
                                <span className="font-bold">{renewal.freshForfeitPoints} 點</span>
                              </>
                            )}
                            {renewal.freshForfeitPoints > 0 &&
                              renewal.freshForfeitReferrals > 0 &&
                              '、'}
                            {renewal.freshForfeitReferrals > 0 && (
                              <>
                                累積推薦{' '}
                                <span className="font-bold">
                                  {renewal.freshForfeitReferrals} 位
                                </span>
                              </>
                            )}
                            將全部歸零，且無法復原。
                          </>
                        }
                      />
                    )}

                    <div className="space-y-1 p-3 bg-muted rounded-lg">
                      <label className="text-sm font-medium" htmlFor="new-referral-code">
                        新推薦碼（選填）
                      </label>
                      <Input
                        id="new-referral-code"
                        ref={newCodeInputRef}
                        value={newReferralCode}
                        placeholder={
                          // 只有留空＝維持原推薦人時才提示目前的碼；自動綁定的預設碼不外洩（決定 4）
                          freshCodePlaceholder(
                            pendingUser.referredByCode ?? null,
                            !!pendingUser.isAutoReferral,
                            freshDefaultAvailable,
                            freshDefaultIsCurrent,
                          )
                        }
                        aria-invalid={newCodeStatus === 'invalid' || undefined}
                        aria-describedby={
                          // 錯誤在前（讀屏先唸錯誤），說明常駐在後
                          newCodeStatus === 'invalid'
                            ? 'new-referral-code-error fresh-code-hint'
                            : 'fresh-code-hint'
                        }
                        onChange={(e) => {
                          // 續約換線的碼與註冊走同一組規則——全形數字一樣要摺。
                          setNewReferralCode(normalizeReferralCode(e.target.value));
                          newCodeSeq.current++;
                          setNewCodeStatus('idle');
                          setNewReferrerName(null);
                          setNewCodeInvalidMessage(null);
                        }}
                        onBlur={() => {
                          // 後端已判定這個碼成環（REFERRAL_CYCLE）且碼沒改過：不重驗，
                          // 否則 validate 回「有效」會把環的原因洗掉。
                          if (newCodeInvalidMessage) return;
                          handleValidateNewCode(newReferralCode);
                        }}
                        data-testid="new-referral-code-input"
                      />
                      {newCodeStatus === 'checking' && (
                        <p className="text-xs text-muted-foreground">
                          <Loader2 className="inline h-3 w-3 animate-spin mr-1" />
                          驗證中…
                        </p>
                      )}
                      {newCodeStatus === 'valid' && newReferrerName && (
                        <p
                          className="text-xs text-success-subtle-foreground"
                          data-testid="new-referrer-name"
                        >
                          推薦人：{newReferrerName}
                        </p>
                      )}
                      {newCodeStatus === 'invalid' && (
                        <p
                          id="new-referral-code-error"
                          className="text-xs text-destructive-subtle-foreground"
                        >
                          {newCodeInvalidMessage ?? '推薦碼不存在或已失效'}
                        </p>
                      )}
                      {newCodeStatus === 'unavailable' && (
                        <p className="text-xs text-warning-subtle-foreground">
                          {newCodeUnavailableMessage ?? '暫時無法驗證，請稍後再試'}
                        </p>
                      )}
                      {/* W5-51（S6）：與新約確認框同一文案來源（freshRenewalCopy）——留空會不會
                          換推薦人，依後端會套用的來源說；不解釋預設推薦碼機制（§7.4）。 */}
                      <p
                        id="fresh-code-hint"
                        className="text-xs text-muted-foreground"
                        data-testid="fresh-code-hint"
                      >
                        {freshCodeHint(freshDefaultAvailable, freshDefaultIsCurrent)}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 付款金額 */}
          <div className="space-y-2">
            <div className="flex justify-between items-baseline">
              <span className="text-sm text-muted-foreground">年費</span>
              <div className="text-right">
                <div className="text-3xl font-bold">NT$ 1,200</div>
                {/* <div className="text-sm text-muted-foreground">
                  平均每月 NT$ 100
                </div> */}
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <Button
              onClick={handlePayUniPayment}
              disabled={
                isLoading ||
                isButtonLocked ||
                suspensionPending ||
                checkoutNotice === 'modeRetry' ||
                checkoutNotice === 'modeContact' ||
                checkoutNotice === 'paidPendingNoTrade' ||
                !isProfileComplete(pendingUser)
              }
              className="w-full"
              size="lg"
              data-testid="payuni-pay-button"
            >
              {isLoading ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  處理中...
                </>
              ) : isButtonLocked ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  請稍候 <span data-testid="lock-countdown">{lockCountdown}</span> 秒
                </>
              ) : (
                <>
                  <CreditCard className="mr-2 h-4 w-4" />
                  前往統一金流付款
                </>
              )}
            </Button>

            {/* 外層常駐、只換內容，讀屏才會念；空的時候用 sr-only 脫離版面，平常不多出間距。 */}
            <div
              aria-live="polite"
              data-testid="payment-help"
              className={showUnfinishedNotice ? undefined : 'sr-only'}
            >
              {showUnfinishedNotice && <UnfinishedPaymentHelp />}
            </div>

            {suspensionPending && (
              <p className="text-sm text-center text-muted-foreground" role="status">
                正在確認您的會員狀態…
              </p>
            )}
            {!suspensionPending && serverProfileUnconfirmed && (
              <LoadErrorCallout
                ref={profileRetry.errorRef}
                title="暫時無法確認會員狀態"
                description="仍可直接付款，送出時會再確認一次。"
                retryLabel="重試"
                onRetry={() => profileRetry.retry(retryServerProfile)}
              />
            )}
            {checkoutNotice === 'modeRetry' && (
              <StatusCallout
                variant="warning"
                title="暫時無法確認會員狀態"
                action={
                  <Button tone="secondary" size="sm" onClick={retryRenewalIdentity}>
                    重試
                  </Button>
                }
              />
            )}
            {checkoutNotice === 'modeContact' && (
              <StatusCallout
                variant="warning"
                title="無法確認您的會員資料，請聯絡客服"
                description={`LINE 官方帳號 ${LINE_OFFICIAL_ACCOUNT_HANDLE}`}
              />
            )}
            {checkoutNotice === 'paidPendingNoTrade' && (
              <StatusCallout
                variant="warning"
                title="付款已完成，開通處理中，請聯絡客服"
                description={`LINE 官方帳號 ${LINE_OFFICIAL_ACCOUNT_HANDLE}`}
              />
            )}

            {/* 資料未填齊時，說明付款鈕為何反灰，並給一個回填資料的明確入口，
                避免使用者面對一顆「按不動」的按鈕不知所措。資料已鎖定者這個
                入口必定失敗，同上方「編輯」一併不顯示。
                防禦性分支：目前的載入流程走不到這裡——pendingUser 只在通過
                isProfileComplete 後才寫入（API 分支經 resolveCheckoutPageRedirect、
                localStorage 分支經本檔的完整度檢查），寫入後不再變動。所以沒有
                元件測試：導頁後畫面停在載入態，任何斷言都會恆真。 */}
            {!isProfileComplete(pendingUser) && !isProfileLocked && (
              <p
                className="text-sm text-center text-muted-foreground"
                data-testid="incomplete-profile-hint"
              >
                請先{' '}
                <button
                  type="button"
                  onClick={handleEdit}
                  className="underline underline-offset-2 hover:text-foreground"
                >
                  完成個人資料
                </button>{' '}
                才能付款
              </p>
            )}

            <Button
              tone="secondary"
              onClick={handleCancel}
              disabled={isLoading || isButtonLocked}
              className="w-full"
              data-testid="cancel-payment-button"
            >
              {isRenewal ? '稍後再說' : '登出，稍後再付款'}
            </Button>
          </div>

          {/* AC-15：fresh 的二次確認——內容依情境組合清空數字與補繳警語。 */}
          <AlertDialog open={freshConfirmOpen} onOpenChange={setFreshConfirmOpen}>
            <AlertDialogContent data-testid="fresh-confirm-dialog" className={privateClass()}>
              <AlertDialogHeader>
                <AlertDialogTitle>確定要以新約重新開始嗎？</AlertDialogTitle>
                <AlertDialogDescription asChild>
                  {/* 段落多時（資產＋補繳＋推薦人）小螢幕可捲動；確認鈕在捲動區外。 */}
                  <div
                    className="space-y-2 text-left max-h-[50vh] overflow-y-auto"
                    role="region"
                    aria-label="新約影響說明"
                    // biome-ignore lint/a11y/noNoninteractiveTabindex: 可捲動區需能以鍵盤捲動
                    tabIndex={0}
                  >
                    {/* 零值子句不唸（同揭露卡片）。 */}
                    {renewal &&
                      (renewal.freshForfeitPoints > 0 || renewal.freshForfeitReferrals > 0) && (
                        <p>
                          目前
                          {renewal.freshForfeitPoints > 0 &&
                            `約 ${renewal.freshForfeitPoints} 點可提領回饋`}
                          {renewal.freshForfeitPoints > 0 &&
                            renewal.freshForfeitReferrals > 0 &&
                            '與'}
                          {renewal.freshForfeitReferrals > 0 &&
                            `累積推薦 ${renewal.freshForfeitReferrals} 位`}
                          將全部清空，無法復原。
                        </p>
                      )}
                    {/* AC-15（plan §4 範本）：唸出本輪已付的具體筆數與金額。 */}
                    {renewal?.hasPaidAnyBackfill && paidUpToDay && (
                      <p>
                        您已為「接續原效期」付款 {renewal.paidBackfillCount} 筆（NT${' '}
                        {renewal.paidBackfillAmount.toLocaleString('en-US')}，已補至{' '}
                        {formatTwDate(paidUpToDay)}
                        ），改選新約後這些效期不會退還，也不會保留到新約。
                      </p>
                    )}
                    {!freshHasAssets && <p>目前沒有點數或推薦紀錄需要清空。</p>}
                    {freshReferrerLine && <p>{freshReferrerLine}</p>}
                    <p>新約將自付款日起重新計算一年效期。</p>
                  </div>
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel data-testid="fresh-confirm-cancel">再想想</AlertDialogCancel>
                {/* 有資產＝會失去、無法復原 → 紅實心（§12.11，#354 裁決 #10）；無資產只換推薦人
                    與重算效期 → 流程鈕（W5-51）。 */}
                <AlertDialogAction
                  variant={freshHasAssets ? 'destructive' : undefined}
                  data-testid="fresh-confirm-action"
                  onClick={() => {
                    setFreshConfirmOpen(false);
                    submitPayment();
                  }}
                >
                  確認並前往付款
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </CardContent>
      </Card>
    </div>
  );
}
