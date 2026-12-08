import type React from 'react';
import {
  useState,
  useMemo,
  useEffect,
  useLayoutEffect,
  useContext,
  useRef,
  useCallback,
} from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { UserContext } from '../App';
import { Button } from './ui/button';
import { Card, CardContent } from './ui/card';
import { Input } from './ui/input';
import { Skeleton } from './ui/skeleton';
import { FOCUS_RING } from './ui/focusRing';
import { MapPin, ChevronDown, Search, SlidersHorizontal } from 'lucide-react';
import { ImageWithFallback } from './figma/ImageWithFallback';
import { GenderBadge } from './common/GenderBadge';
import { FilterCountBadge } from './common/FilterCountBadge';
import { CategoryFilterChips } from './home/CategoryFilterChips';
import { CategoryBadge } from './common/CategoryBadge';
import { useCustomCategories } from '../hooks/useCustomCategories';
import { FilterChip } from './common/FilterChip';
import { LoadErrorCallout } from './common/LoadErrorCallout';
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from './ui/sheet';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { cn } from './ui/utils';
import { TAIWAN_CITIES, TAIWAN_REGIONS, GENDER_OPTIONS } from '../utils/constants';
import { authViewOrFallback, showsMemberChrome } from '../utils/authView';
import { createClient } from '../utils/supabase/client';
import {
  toggleCity,
  toggleCityDistrict,
  cityDistricts,
  listingMatchesDistricts,
  type DistrictSelectionByCity,
} from '../utils/districtSelection';
import { filterAndSortListings } from '../utils/homeListingOrder';
import { getLoadedDistrictTable, loadDistrictTable } from '../utils/districtTableLoader';
import type { Coords } from '../utils/homeListingsCache';
import type { DistrictTable } from '../utils/listingDistanceOrder';
import {
  GEO_WAIT_MS,
  runReorder,
  takeReorderSnapshot,
  type ReorderSnapshot,
} from '../utils/homeReorder';
import { readHomeViewMode, writeHomeViewMode, type HomeViewMode } from '../utils/homeViewMode';
import { HomeViewToggle } from './home/HomeViewToggle';
import { ListingLink, OpenListingContext } from './home/ListingLink';
import { MobilePhotoWallCard } from './home/MobilePhotoWallCard';
import type { PublicListingRow } from '../types/listing';
import {
  getCachedCoords,
  getOrderMode,
  setOrderMode,
  getCachedFilters,
  freezeBrowseContext,
  getBrowseContext,
  getCachedListings,
  getLastViewedId,
  getSavedScrollY,
  resetHomeView,
  saveScrollY,
  setCachedCoords,
  setCachedFilters,
  setCachedListings,
} from '../utils/homeListingsCache';
import { prefersReducedMotion } from '../utils/motionPreference';
import { fetchAllListings as fetchListingsPaged } from '../utils/fetchAllListings';

// 把某張刊登卡捲到畫面中央。手機與桌機兩套版面同時在 DOM 裡（CSS 切換顯示），所以挑
// 「看得見」的那個；找不到任何一張時回 false，呼叫端退回既有的捲動位置。
function scrollToListing(id: string): boolean {
  const matches = Array.from(document.querySelectorAll<HTMLElement>(`[data-listing-id="${id}"]`));
  const target = matches.find((el) => el.getClientRects().length > 0) ?? matches[0];
  if (!target) return false;
  target.scrollIntoView({
    block: 'center',
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  });
  return true;
}

// 依 districts 陣列組出可讀的地區字串：有「全區」只顯示全區，否則最多前 10 個。
// 手機與桌面卡片共用，避免重複邏輯。
const formatDistrict = (serviceProvider: PublicListingRow): string => {
  if (serviceProvider.districts.length === 0) {
    return '';
  }
  if (serviceProvider.districts.includes('全區')) {
    return '全區';
  }
  const maxDisplay = 10;
  const districts = serviceProvider.districts.slice(0, maxDisplay);
  const displayText = districts.join(', ');
  return serviceProvider.districts.length > maxDisplay ? `${displayText}...` : displayText;
};

// 從首頁進站時，座標表在模組載入就開始預載（動態 chunk，不進 entry），比元件掛載更早；
// 其他入口（分享連結直開詳情、後台、登入）不付這筆流量，掛載首頁時才載。失敗由掛載處的 catch 處理。
if (typeof location !== 'undefined' && location.pathname === '/')
  loadDistrictTable().catch(() => {});

export function HomePage() {
  // 登入會員在手機版有固定底部導覽列（BottomNav），浮動搜尋／篩選工具列
  // 需要上移避開。
  const { isLoggedIn, authView } = useContext(UserContext);
  // 只有返回（POP）才還原搜尋／篩選與捲動；其他進入方式（點 logo、導覽列、REPLACE）
  // 一律乾淨首頁。重設放在 lazy initializer：先於下方各 state 的快取讀取、每次掛載一次，
  // 且冪等（StrictMode 重跑無害）。清單與座標快取刻意保留，避免又閃骨架。
  const navigationType = useNavigationType();
  useState(() => {
    if (navigationType !== 'POP') resetHomeView();
  });
  // 搜尋／篩選初值取快取：從詳情頁返回時條件與結果原樣還原（重整則回預設）。
  const [selectedCategory, setSelectedCategory] = useState<string>(
    () => getCachedFilters().category,
  );
  // 篩選器的自訂類別與刊登表單走同一條路徑（public_listing_categories view）。
  // 不從已載入的 serviceProviders 就地推導：那支查詢沒有 limit，撞到 PostgREST
  // 列數上限時它拿到的不是全部刊登，於是表單列得出某個自訂類別、這裡卻篩不到
  // 任何一筆。全站對「哪些類別存在」只該有一個答案。
  const { customCategories } = useCustomCategories();
  const [searchQuery, setSearchQuery] = useState<string>(() => getCachedFilters().searchQuery);
  // 以縣市為 scope 的選區狀態（見 districtSelection.ts 的說明）：
  // 每個縣市的「全區」與區選擇互相獨立，同名區不再跨縣市誤配。
  const [districtsByCity, setDistrictsByCity] = useState<DistrictSelectionByCity>(
    () => getCachedFilters().districtsByCity,
  );
  const selectedCities = Object.keys(districtsByCity);
  const [selectedGenders, setSelectedGenders] = useState<string[]>(
    () => getCachedFilters().genders,
  );
  // 已在首頁時再點 logo／導覽列「首頁」：PUSH 到同一路徑不會重新掛載，上面的初始化
  // 重設不會跑。改看 location.key——每次導航都換新 key；掛載當下那把已由初始化處理，
  // 其後出現新 key 且非 POP 才是「重新開始」：清空搜尋與全部篩選、捲回頂端。
  // 清單快取不動（不閃骨架）。
  const { key: locationKey } = useLocation();
  const handledKey = useRef(locationKey);
  useEffect(() => {
    if (handledKey.current === locationKey) return;
    handledKey.current = locationKey;
    if (navigationType === 'POP') return;
    resetHomeView();
    setSelectedCategory('');
    setSelectedGenders([]);
    setDistrictsByCity({});
    setSearchQuery('');
    window.scrollTo(0, 0);
  }, [locationKey, navigationType]);
  useEffect(() => {
    setCachedFilters({
      searchQuery,
      category: selectedCategory,
      genders: selectedGenders,
      districtsByCity,
    });
  }, [searchQuery, selectedCategory, selectedGenders, districtsByCity]);

  // 手機首頁的檢視密度：預設 3 欄照片牆，回訪者沿用上次選擇（見 homeViewMode.ts）。
  // 以 lazy initializer 在首個 render 就讀回偏好，避免先閃一下預設再跳成偏好。
  const [viewMode, setViewMode] = useState<HomeViewMode>(() => readHomeViewMode());
  useEffect(() => {
    writeHomeViewMode(viewMode);
  }, [viewMode]);

  // ✅ 数据状态管理
  // 從詳情頁返回時先用 route 外的快取即時渲染（不閃骨架），背景再靜默重驗。
  const [serviceProviders, setServiceProviders] = useState<PublicListingRow[]>(
    () => getCachedListings() ?? [],
  );
  const [loading, setLoading] = useState(() => getCachedListings() === null);
  // 載入失敗與「真的沒有刊登」是兩回事：失敗要顯示錯誤與重試，
  // 不能偽裝成「目前沒有可用的服務者」空狀態。
  const [loadError, setLoadError] = useState(false);

  // 使用者真實座標（取得授權後才用來做「由近到遠」排序）。
  // 原本寫死台北市政府座標，對非台北使用者的距離排序具誤導性；
  // 未授權 / 不支援時保留後端的最新排序（created_at desc），不假裝依距離。
  // 初值取快取座標：返回時首次渲染就是由近到遠，不會先 created_at 再跳成距離排序。
  // 返回時若離開前畫面是最新序（座標當時還沒到），本次造訪就不採用座標：沿用離開前的順序，
  // 否則返回後定位立刻命中瀏覽器快取，會在使用者眼前重排。PUSH 進首頁已由 resetHomeView 清掉。
  const [keepLatestOrder] = useState(() => getOrderMode() === 'latest');
  const [userCoords, setUserCoords] = useState<{ lat: number; lng: number } | null>(() =>
    getOrderMode() === 'latest' ? null : getCachedCoords(),
  );

  // 區中心座標表（動態 chunk，不進 entry；與清單 fetch、定位、permissions.query 在掛載時並行）。
  // 載入失敗＝維持最新排序（靜默），不影響清單。
  const [districtTable, setDistrictTable] = useState<DistrictTable | null>(() =>
    getLoadedDistrictTable(),
  );

  // 冷載入的定位等待（W5-25）：只有「無快取清單、無快取座標、定位已授權」才把首次顯示延後到
  // 座標與座標表就位（或自掛載起 1.5 秒）；有快取清單（返回）一律立即顯示，座標晚到再重排。
  // 初值先假設會等（有 permissions API 與定位才可能等），查到非 granted 立刻解除。
  const [geoWaiting, setGeoWaiting] = useState(
    () =>
      getCachedListings() === null &&
      getCachedCoords() === null &&
      typeof navigator !== 'undefined' &&
      !!navigator.geolocation &&
      !!navigator.permissions?.query,
  );
  const waiting = geoWaiting && !(userCoords && districtTable);
  // 讀取失敗不被定位等待蓋住（錯誤框與焦點照常出現）。
  const showSkeleton = loading || (waiting && !loadError);

  // 座標與座標表的最新值（回呼裡讀）、清單是否已顯示、等待重排的「重排前」快照。
  const coordsRef = useRef(userCoords);
  const tableRef = useRef(districtTable);
  const displayedRef = useRef(false);
  const flipSnapshot = useRef<ReorderSnapshot | null>(null);
  const flipHandle = useRef<{ cancel: () => void } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 座標或座標表到位。若這次讓清單從「最新序」變成「距離序」且清單已顯示，先記下重排前的位置。
  const applyGeo = (next: { coords?: Coords; table?: DistrictTable }) => {
    // 已有座標（返回路徑的快取、或本次造訪已定位）就不再收新座標：新座標只會讓使用者眼前的
    // 順序靜默重排；首頁已卸載（使用者在詳情頁時才到）也不寫快取，否則返回時順序跟離開前不同。
    if (next.coords && (keepLatestOrder || coordsRef.current || !mountedRef.current)) return;
    const wasDistance = !!(coordsRef.current && tableRef.current);
    if (next.coords) {
      coordsRef.current = next.coords;
      setCachedCoords(next.coords);
      setUserCoords(next.coords);
    }
    if (next.table) {
      tableRef.current = next.table;
      setDistrictTable(next.table);
    }
    const isDistance = !!(coordsRef.current && tableRef.current);
    if (!wasDistance && isDistance && displayedRef.current && listRef.current) {
      flipHandle.current?.cancel(); // 量測前先取消進行中的動畫，免得把動畫中的 transform 當基準
      flipSnapshot.current = takeReorderSnapshot(listRef.current);
    }
  };

  useEffect(() => {
    let alive = true;
    const stopWaiting = () => alive && setGeoWaiting(false);
    loadDistrictTable()
      .then((table) => alive && applyGeo({ table }))
      .catch(stopWaiting);
    if (!geoWaiting) {
      return () => {
        alive = false;
      };
    }
    const timer = setTimeout(stopWaiting, GEO_WAIT_MS);
    navigator.permissions
      .query({ name: 'geolocation' })
      .then((r) => r.state !== 'granted' && stopWaiting())
      .catch(stopWaiting);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);

  // ✅ 获取所有活跃刊登
  useEffect(() => {
    fetchAllListings({ silent: getCachedListings() !== null });
  }, []);

  // 嘗試取得使用者定位（失敗則沿用最新排序）
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        applyGeo({ coords: { lat: pos.coords.latitude, lng: pos.coords.longitude } });
      },
      // 失敗不清掉既有座標：排序沿用已經顯示的那一個，不為一次逾時就跳回最新排序；
      // 也不再等（POSITION_UNAVAILABLE、快速逾時時不必白等滿 1.5 秒）。
      () => setGeoWaiting(false),
      { timeout: 8000, maximumAge: 300000 },
    );
  }, []);

  // 離開首頁時記下捲動位置，返回時還原（清單由快取即時渲染，版面高度已就位）。
  useEffect(() => {
    const restore = getSavedScrollY();
    if (getCachedListings() !== null) {
      // 換過篇才把最後看的那張卡捲到中央；沒換篇（lastViewedId 為空或就是點進去的那張）
      // 或那張已不在清單內，都維持離開前的捲動位置（W2-10、W5-28）。
      const last = getLastViewedId();
      const moved = last !== null && last !== getBrowseContext()?.entryId;
      if (!(moved && scrollToListing(last)) && restore > 0) window.scrollTo(0, restore);
    }
    return () => saveScrollY(window.scrollY);
  }, []);

  // silent：已有快取內容時的背景重驗——不切回骨架；失敗就沿用快取，不把畫面換成錯誤框。
  const fetchAllListings = async ({ silent = false }: { silent?: boolean } = {}) => {
    if (!silent) {
      setLoading(true);
      setLoadError(false);
    }
    try {
      const supabase = createClient();
      const listings = await fetchListingsPaged<any>(
        () =>
          supabase
            .from('public_listings')
            .select('*', { count: 'exact' })
            .order('created_at', { ascending: false })
            .order('id', { ascending: false }),
        (from, to) =>
          supabase
            .from('public_listings')
            .select('*')
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .range(from, to),
      );
      setCachedListings(listings || []);
      setServiceProviders(listings || []);
      setLoadError(false);
    } catch (error) {
      console.error('獲取刊登列表失敗:', error);
      if (!silent) {
        setServiceProviders([]);
        setLoadError(true);
      }
    } finally {
      setLoading(false);
    }
  };

  // 焦點跟著使用者的重新載入走（ui-ux-guidelines §9 焦點後備落點），與詳情頁同款：錯誤框
  // 一換成骨架，按下的「重新載入」就卸載了。按下時焦點交給骨架；落地時焦點若已掉到 body，
  // 失敗交給錯誤框、成功交給頁面標題。首次載入不搶焦點。
  const focusAfterLoad = useRef(false);
  const skeletonRef = useRef<HTMLOutputElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const handleReload = () => {
    focusAfterLoad.current = true;
    fetchAllListings();
  };

  useEffect(() => {
    if (!focusAfterLoad.current) return;
    if (loading) {
      skeletonRef.current?.focus();
      return;
    }
    focusAfterLoad.current = false;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    (loadError ? errorRef : headingRef).current?.focus();
  }, [loading, loadError]);

  const filteredServiceProviders = useMemo(
    () =>
      filterAndSortListings(
        serviceProviders,
        { searchQuery, category: selectedCategory, genders: selectedGenders, districtsByCity },
        userCoords,
        districtTable,
      ),
    [
      serviceProviders,
      searchQuery,
      selectedCategory,
      selectedGenders,
      districtsByCity,
      userCoords,
      districtTable,
    ],
  );

  displayedRef.current = !showSkeleton && filteredServiceProviders.length > 0;
  const orderedByDistance = !!(userCoords && districtTable);
  useEffect(() => {
    if (!showSkeleton) setOrderMode(orderedByDistance ? 'distance' : 'latest');
  }, [showSkeleton, orderedByDistance]);

  // 座標晚到造成的重排：套用新順序後做 FLIP，並維持視窗內第一張可見卡的視覺位置（W5-29）。
  useLayoutEffect(() => {
    const snapshot = flipSnapshot.current;
    const list = listRef.current;
    if (!snapshot || !list) return;
    flipSnapshot.current = null;
    const handle = runReorder(list, snapshot);
    flipHandle.current = handle;
  }, [filteredServiceProviders]);
  useEffect(() => () => flipHandle.current?.cancel(), []);

  // 點卡片時凍結「此刻畫面上的順序」給詳情頁換篇用（W5-26）。
  const openListing = useCallback(
    (id: string) =>
      freezeBrowseContext(
        filteredServiceProviders.map((p) => p.id),
        id,
      ),
    [filteredServiceProviders],
  );

  // 載入中與讀取失敗時沒有「結果數」可說：面板主鈕不寫「查看 0 位」（§6：失敗不寫找到 0 筆）
  const resultCount = showSkeleton || loadError ? null : filteredServiceProviders.length;

  const handleCityChange = (city: string, checked: boolean) => {
    // 勾選縣市＝預設全區；取消＝移除該市整個 key。純函式只動這一市。
    setDistrictsByCity((prev) => toggleCity(prev, city, checked, TAIWAN_REGIONS[city] || []));
  };

  const handleDistrictChange = (city: string, district: string, checked: boolean) => {
    // 單縣市內的「全區↔具體區」語意沿用 handleDistrictSelection（有測試釘住），
    // 縣市之間互不影響。
    setDistrictsByCity((prev) =>
      toggleCityDistrict(prev, city, TAIWAN_REGIONS[city] || [], district, checked),
    );
  };

  const handleGenderChange = (gender: string, checked: boolean) => {
    if (checked) {
      setSelectedGenders([...selectedGenders, gender]);
    } else {
      setSelectedGenders(selectedGenders.filter((g) => g !== gender));
    }
  };

  const clearFilters = () => {
    setSelectedCategory('');
    setSelectedGenders([]);
    setDistrictsByCity({});
    setSearchQuery('');
  };

  const totalFilters = (selectedCategory ? 1 : 0) + selectedGenders.length + selectedCities.length;

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {/* 標題區域 */}
      <div className="text-center space-y-4">
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="text-3xl md:text-4xl font-bold scroll-mt-20 outline-none"
        >
          找到你需要的專業服務
        </h1>
        <p className="text-muted-foreground">Uknow 連結專業服務，讓專業眾所皆知</p>
      </div>

      {/* 桌面：搜尋＋篩選工具列同一列。
          手機：這一列整個隱藏——搜尋與篩選移到底部浮動工具列（拇指熱區、
          浮在內容上不佔版面），首屏直接呈現服務者列表。 */}
      <div className="hidden md:flex md:items-center gap-3">
        <div className="relative md:flex-1">
          <Search
            className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none"
            aria-hidden="true"
          />
          <label htmlFor="service-search" className="sr-only">
            搜尋服務者
          </label>
          <Input
            id="service-search"
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜尋服務者名稱、服務內容或類別"
            className="pl-9"
          />
        </div>

        {/* 桌面篩選：popover 下拉面板，內容與手機共用同一套 chip 元件；
            單選時直接把選中的值寫進按鈕文字，不展開也看得到目前條件 */}
        <div className="flex items-center gap-2">
          <DesktopFilterPopover
            label="性別"
            summary={selectedGenders.length === 1 ? `性別：${selectedGenders[0]}` : undefined}
            count={selectedGenders.length}
            panelClassName="w-auto"
          >
            <GenderFilterChips
              selectedGenders={selectedGenders}
              onGenderChange={handleGenderChange}
            />
          </DesktopFilterPopover>

          <DesktopFilterPopover
            label="服務類別"
            summary={selectedCategory ? `類別：${selectedCategory}` : undefined}
            count={selectedCategory ? 1 : 0}
            panelClassName="w-[min(560px,90vw)]"
          >
            <CategoryFilterChips
              selectedCategory={selectedCategory}
              customCategories={customCategories}
              onSelect={setSelectedCategory}
            />
          </DesktopFilterPopover>

          <DesktopFilterPopover
            label="服務地區"
            summary={selectedCities.length === 1 ? `地區：${selectedCities[0]}` : undefined}
            count={selectedCities.length}
            panelClassName="w-[min(640px,90vw)]"
          >
            <LocationFilterChips
              selectedCities={selectedCities}
              districtsByCity={districtsByCity}
              onCityChange={handleCityChange}
              onDistrictChange={handleDistrictChange}
            />
          </DesktopFilterPopover>
        </div>
      </div>

      {/* 手機版底部浮動工具列：搜尋＋篩選集中在單手拇指熱區，
          浮在內容上、不佔版面；篩選為單一入口的整合面板 */}
      <MobileSearchFilterBar
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        totalFilters={totalFilters}
        hasBottomNav={showsMemberChrome(authViewOrFallback(authView, isLoggedIn))}
        resultCount={resultCount}
        onResetFilters={() => {
          setSelectedGenders([]);
          setSelectedCategory('');
          setDistrictsByCity({});
        }}
      >
        <div className="space-y-6">
          <section className="space-y-2">
            <h3 className="text-sm font-medium">性別</h3>
            <GenderFilterChips
              selectedGenders={selectedGenders}
              onGenderChange={handleGenderChange}
            />
          </section>
          <section className="space-y-2">
            <h3 className="text-sm font-medium">服務類別</h3>
            <CategoryFilterChips
              selectedCategory={selectedCategory}
              customCategories={customCategories}
              onSelect={setSelectedCategory}
            />
          </section>
          <section className="space-y-2">
            <h3 className="text-sm font-medium">服務地區</h3>
            <LocationFilterChips
              selectedCities={selectedCities}
              districtsByCity={districtsByCity}
              onCityChange={handleCityChange}
              onDistrictChange={handleDistrictChange}
            />
          </section>
        </div>
      </MobileSearchFilterBar>

      {/* 結果顯示區域 */}
      <div className="space-y-6">
        {/* 結果統計：載入中也佔住這一列（數字先用骨架），否則資料到位時整片卡片往下
            跳一列高（實測手機 58px、桌機 36px，§5）。檢視切換在載入中照常可按——
            骨架本來就跟著檢視模式走。 */}
        <div className="mb-4">
          <div className="flex justify-between items-center gap-3">
            {showSkeleton ? (
              <Skeleton className="h-5 w-28" />
            ) : loadError ? (
              // 讀取失敗時不說「找到 0 位」——那是空狀態的說法；佔位讓切換鈕留在右邊
              <span />
            ) : (
              <span className="text-sm text-muted-foreground">
                找到 {filteredServiceProviders.length} 位服務者
              </span>
            )}
            <div className="flex items-center gap-2">
              {/* 手機版搜尋／篩選都收進底部工具列後，這裡是面板外
                  唯一的一鍵清除入口，因此不再只限桌面顯示 */}
              {!showSkeleton && totalFilters > 0 && (
                <Button
                  onClick={clearFilters}
                  variant="ghost"
                  size="sm"
                  className="text-xs md:text-sm px-2"
                >
                  清除篩選 ({totalFilters})
                </Button>
              )}
              {/* 檢視方式切換：手機專屬（桌面版面已寬、資訊完整，不提供切換） */}
              <HomeViewToggle value={viewMode} onChange={setViewMode} className="md:hidden" />
            </div>
          </div>
        </div>

        {/* ========== 載入中狀態：骨架屏（與卡片版面一致，降低版面跳動） ========== */}
        {showSkeleton && (
          // <output>（隱含 role="status"）＋名稱＋aria-busy，比照後台 AdminListSkeleton 與
          // 詳情頁骨架；裡面只用 div。
          // tabIndex={-1}：使用者按重新載入時焦點交給它（名稱即播報字）。
          <output
            ref={skeletonRef}
            tabIndex={-1}
            aria-label="載入服務者資料中"
            aria-busy="true"
            className="block scroll-mt-20 outline-none"
          >
            {/* 手機：骨架屏跟著檢視模式走，資料到位時版面不跳動 */}
            <div className="block md:hidden">
              {viewMode === 'photo' ? (
                <div className="grid grid-cols-3 gap-0.5">
                  {Array.from({ length: 9 }).map((_, i) => (
                    <Skeleton key={i} className="aspect-square w-full rounded-none" />
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <MobileCardSkeleton key={i} />
                  ))}
                </div>
              )}
            </div>
            {/* 桌面 2/3 欄 */}
            <div className="hidden md:grid md:grid-cols-2 lg:grid-cols-3 gap-6">
              {Array.from({ length: 6 }).map((_, i) => (
                <DesktopCardSkeleton key={i} />
              ))}
            </div>
          </output>
        )}

        {/* ========== 載入失敗（與空狀態明確區分，提供重試） ========== */}
        {/* 暫時讀不到＝「錯誤但可重試」（LoadErrorCallout，§12.11），與詳情頁的讀取失敗同一款；
            ref 是重新載入後的焦點落點。 */}
        {!showSkeleton && loadError && (
          <LoadErrorCallout
            ref={errorRef}
            title="載入失敗"
            description="無法取得服務者列表，請檢查網路連線後再試一次"
            onRetry={handleReload}
          />
        )}

        {/* ========== 空狀態顯示（僅在載入完成、無錯誤且無資料時） ========== */}
        {!showSkeleton && !loadError && filteredServiceProviders.length === 0 && (
          <div className="text-center py-12">
            <MapPin className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
            <p className="text-muted-foreground text-lg mb-2">
              {totalFilters > 0 || searchQuery.trim()
                ? '沒有找到符合條件的服務者'
                : '目前沒有可用的服務者'}
            </p>
            <p className="text-sm text-muted-foreground mb-4">
              {totalFilters > 0 || searchQuery.trim()
                ? '試試調整搜尋或篩選條件，或清除所有條件來查看更多結果'
                : '請稍後再來看看，或許會有新的服務者加入'}
            </p>
            {(totalFilters > 0 || searchQuery.trim()) && (
              // 手機整寬、桌機文字寬（§12.11；畫面稿唯一畫出的空狀態同此）
              <Button onClick={clearFilters} tone="secondary" className="w-full md:w-auto">
                清除搜尋與篩選
              </Button>
            )}
          </div>
        )}

        {/* ========== 正常顯示資料（僅在載入完成且有資料時） ========== */}
        {!showSkeleton && filteredServiceProviders.length > 0 && (
          <OpenListingContext.Provider value={openListing}>
            <div
              ref={listRef}
              data-listing-list
              className="data-[reordering=true]:pointer-events-none"
            >
              {/* 手機版：依檢視模式在「3 欄照片牆」與「2 欄詳細卡」間切換 */}
              <div className="block md:hidden">
                {viewMode === 'photo' ? (
                  <div className="grid grid-cols-3 gap-0.5">
                    {filteredServiceProviders.map((serviceProvider) => (
                      <MobilePhotoWallCard
                        key={serviceProvider.id}
                        serviceProvider={serviceProvider}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-3">
                    {filteredServiceProviders.map((serviceProvider) => (
                      <MobileServiceProviderCard
                        key={serviceProvider.id}
                        serviceProvider={serviceProvider}
                      />
                    ))}
                  </div>
                )}
              </div>

              {/* 桌面版卡片網格 */}
              <div className="hidden md:grid md:grid-cols-2 lg:grid-cols-3 gap-6">
                {filteredServiceProviders.map((serviceProvider) => (
                  <ServiceProviderCard key={serviceProvider.id} serviceProvider={serviceProvider} />
                ))}
              </div>
            </div>
          </OpenListingContext.Provider>
        )}
      </div>

      {/* 手機版底部工具列的佔位：避免最後一排卡片與頁尾被浮動列蓋住 */}
      <div className="h-20 md:hidden" aria-hidden="true" />
    </div>
  );
}

// ============================================
// 篩選 UI（手機底部面板與桌面折疊區共用同一套 chip 內容元件）
// ============================================

// 面板主鈕：有結果數時回饋「查看 N 位服務者」；載入中或讀取失敗時沒有數字可說。
function resultLabel(resultCount: number | null): string {
  return resultCount === null ? '查看結果' : `查看 ${resultCount} 位服務者`;
}

// 手機版篩選面板：從螢幕底部彈出（單手拇指可及），而非右側全幅滑出。
// 關閉動線以底部的「查看 N 位服務者」主按鈕為主（同時回饋目前結果數），
// 點背景遮罩也可關閉；右上角 X 僅作為輔助。
function MobileFilterSheet({
  trigger,
  title,
  description,
  resultCount,
  showReset,
  onReset,
  children,
}: {
  /** 開啟面板的觸發元素（會以 asChild 掛上 SheetTrigger） */
  trigger: React.ReactNode;
  title: string;
  description: string;
  /** 目前條件下的即時結果數，顯示在主按鈕上作為即時回饋；載入中或讀取失敗時是 null */
  resultCount: number | null;
  /** 是否顯示「重設」（有任一條件時才出現） */
  showReset: boolean;
  onReset: () => void;
  children: React.ReactNode;
}) {
  return (
    <Sheet>
      <SheetTrigger asChild>{trigger}</SheetTrigger>
      <SheetContent side="bottom" className="max-h-[85vh] rounded-t-2xl gap-0 p-0">
        {/* 底部面板慣例的抓握指示條 */}
        <div
          className="mx-auto mt-3 h-1.5 w-10 shrink-0 rounded-full bg-muted"
          aria-hidden="true"
        />
        <SheetHeader className="px-4 pt-2 pb-3">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{children}</div>
        <SheetFooter className="mt-0 flex-row gap-3 border-t p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {/* 兩顆並排等寬，次要在左、主要在右（§12.11、畫面稿篩選面板） */}
          {showReset && (
            <Button tone="secondary" onClick={onReset} className="min-h-12 flex-1">
              重設
            </Button>
          )}
          <SheetClose asChild>
            <Button className="min-h-12 flex-1">{resultLabel(resultCount)}</Button>
          </SheetClose>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

// 手機版底部浮動工具列：搜尋與篩選的唯一入口。
//
// 設計取捨（對應「操作習慣在下方」與「不想讓搜尋列常駐佔位」兩個訴求）：
//   - fixed 浮在內容上方（含 safe-area 偏移），版面零佔用，首屏留給服務者列表；
//   - 預設收合成圓形按鈕（FAB）、點擊展開成長條：長條會遮到底下的內容
//     與按鈕，收合後只剩一顆圓；徽章顯示「搜尋＋篩選」總條件數，
//     狀態不因收合而消失；
//   - 登入會員的手機版有固定底部導覽列（BottomNav，56px＋safe-area），
//     工具列自動上移避開，兩態都不遮擋導覽按鈕；
//   - 搜尋開「頂部」覆蓋層而非底部面板——軟鍵盤從下方升起，輸入框在上方
//     永遠不會被鍵盤遮住（底部面板＋鍵盤在 iOS Safari 有遮擋/跳動的既知問題）；
//     輸入即時過濾，主按鈕同步顯示結果數；
//   - 篩選收斂成單一入口的整合面板（性別／類別／地區三個區塊一次看完），
//     取代原本三顆並排小按鈕；工具列上以數量徽章與搜尋字樣回饋目前條件。
function MobileSearchFilterBar({
  searchQuery,
  onSearchChange,
  totalFilters,
  hasBottomNav,
  resultCount,
  onResetFilters,
  children,
}: {
  searchQuery: string;
  onSearchChange: (value: string) => void;
  totalFilters: number;
  /** 登入會員的固定底部導覽列存在時，工具列上移避開 */
  hasBottomNav: boolean;
  /** 載入中或讀取失敗時是 null（沒有結果數可說） */
  resultCount: number | null;
  /** 清除全部篩選條件（不含搜尋字串，搜尋在搜尋面板內清除） */
  onResetFilters: () => void;
  /** 整合篩選面板的內容（三個 chip 區塊） */
  children: React.ReactNode;
}) {
  // 一律預設收合：首頁的主角是內容，工具列常駐展開仍會遮到底下的
  // 卡片與按鈕；FAB 上的條件徽章確保收合時狀態仍可見。
  const [expanded, setExpanded] = useState(false);

  // 搜尋字串也算一項條件：收合後仍能從徽章看出「目前有條件生效」
  const activeCount = totalFilters + (searchQuery.trim() ? 1 : 0);

  // BottomNav 高 56px（min-h）＋ safe-area，再留 12px 間距
  const offsetClass = hasBottomNav
    ? 'bottom-[calc(56px+env(safe-area-inset-bottom)+0.75rem)]'
    : 'bottom-[max(1rem,env(safe-area-inset-bottom))]';

  if (!expanded) {
    return (
      <div className={cn('md:hidden fixed right-4 z-40', offsetClass)}>
        <button
          type="button"
          onClick={() => setExpanded(true)}
          aria-label="展開搜尋與篩選"
          aria-expanded={false}
          className={cn(
            'relative flex h-14 w-14 items-center justify-center rounded-full border border-raised-border bg-raised shadow-raised animate-in fade-in zoom-in-90 duration-200',
            FOCUS_RING,
          )}
        >
          <Search className="h-5 w-5" aria-hidden="true" />
          {activeCount > 0 && (
            <FilterCountBadge
              count={activeCount}
              className="absolute -top-0.5 -right-0.5 bg-primary text-primary-foreground"
            />
          )}
        </button>
      </div>
    );
  }

  return (
    <div className={cn('md:hidden fixed inset-x-4 z-40', offsetClass)}>
      <div className="flex items-stretch rounded-full border border-raised-border bg-raised shadow-raised animate-in fade-in zoom-in-95 duration-200">
        {/* 搜尋入口：顯示目前搜尋字樣作為狀態回饋 */}
        <Sheet>
          <SheetTrigger asChild>
            <button
              type="button"
              className={cn(
                'flex min-w-0 flex-1 items-center gap-2 rounded-l-full px-4 py-3 text-left',
                FOCUS_RING,
              )}
            >
              <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              {searchQuery ? (
                <span className="truncate text-sm">{searchQuery}</span>
              ) : (
                <span className="truncate text-sm text-muted-foreground">搜尋服務者</span>
              )}
            </button>
          </SheetTrigger>
          <SheetContent side="top" className="gap-0 p-0">
            <SheetHeader className="px-4 pt-4 pb-2">
              <SheetTitle>搜尋服務者</SheetTitle>
              <SheetDescription>輸入名稱、服務內容或類別，結果即時更新</SheetDescription>
            </SheetHeader>
            <div className="px-4 pb-4">
              <div className="relative">
                <Search
                  className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none"
                  aria-hidden="true"
                />
                <Input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => onSearchChange(e.target.value)}
                  placeholder="搜尋服務者名稱、服務內容或類別"
                  className="pl-9"
                  aria-label="搜尋服務者"
                  autoFocus
                />
              </div>
            </div>
            <SheetFooter className="mt-0 flex-row gap-3 border-t p-4">
              {searchQuery && (
                <Button
                  tone="secondary"
                  onClick={() => onSearchChange('')}
                  className="min-h-12 flex-1"
                >
                  清除
                </Button>
              )}
              <SheetClose asChild>
                <Button className="min-h-12 flex-1">{resultLabel(resultCount)}</Button>
              </SheetClose>
            </SheetFooter>
          </SheetContent>
        </Sheet>

        <div className="my-2 w-px shrink-0 bg-raised-border" aria-hidden="true" />

        {/* 篩選入口：單一整合面板 */}
        <MobileFilterSheet
          trigger={
            <button
              type="button"
              className={cn('flex shrink-0 items-center gap-1.5 px-4 py-3', FOCUS_RING)}
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
              <span className="text-sm">篩選</span>
              <FilterCountBadge count={totalFilters} />
            </button>
          }
          title="篩選"
          description="設定條件來縮小服務者範圍"
          resultCount={resultCount}
          showReset={totalFilters > 0}
          onReset={onResetFilters}
        >
          {children}
        </MobileFilterSheet>

        <div className="my-2 w-px shrink-0 bg-raised-border" aria-hidden="true" />

        {/* 收合：縮成圓形按鈕，避免長條遮住底下的內容 */}
        <button
          type="button"
          onClick={() => setExpanded(false)}
          aria-label="收合搜尋與篩選"
          aria-expanded={true}
          className={cn(
            'flex shrink-0 items-center rounded-r-full px-3 text-muted-foreground',
            FOCUS_RING,
          )}
        >
          <ChevronDown className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

// 桌面版篩選：搜尋列旁的 popover 下拉按鈕。
// 原本三列全寬 Collapsible 收合列各只有短標題＋箭頭，包在大卡片裡
// 佔了近半屏卻幾乎全是留白；改為工具列後整個篩選區只佔一列高度，
// 面板浮出、不推擠結果列表。單選條件直接把值寫進按鈕文字（如「類別：美髮」），
// 多選則顯示數量徽章，不展開也能看到目前條件。
function DesktopFilterPopover({
  label,
  summary,
  count,
  panelClassName,
  children,
}: {
  label: string;
  /** 已選條件的摘要文字（取代 label 顯示）；未選或多選時傳 undefined */
  summary?: string;
  count: number;
  panelClassName?: string;
  children: React.ReactNode;
}) {
  const active = count > 0;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          tone="secondary"
          size="sm"
          className={cn(
            'h-9 gap-1.5 rounded-full',
            // max-w：摘要會把選中的值寫進按鈕文字（「類別：寵物美容」），
            // 而自訂類別最長 10 字。Button 基底帶 whitespace-nowrap shrink-0，
            // 沒有上限時這顆鈕會在同一列把搜尋框（md:flex-1）擠掉——768px
            // 附近最明顯，又是一次「手機對、桌機錯」。
            'max-w-[14rem]',
            // 有套用篩選＝有框元件的選取態（§12.12）：框線灰字單圈 2px，不疊底色。
            active && 'border-sel ring-1 ring-sel',
          )}
          title={summary ?? label}
        >
          <span className="truncate">{summary ?? label}</span>
          {/* 摘要已含選中的值時不再重複顯示數字 */}
          {!summary && <FilterCountBadge count={count} />}
          <ChevronDown className="h-4 w-4 opacity-60" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} className={cn('p-4', panelClassName)}>
        {children}
      </PopoverContent>
    </Popover>
  );
}

function GenderFilterChips({
  selectedGenders,
  onGenderChange,
}: {
  selectedGenders: string[];
  onGenderChange: (gender: string, checked: boolean) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {GENDER_OPTIONS.map((gender) => (
        <FilterChip
          key={gender}
          label={gender}
          selected={selectedGenders.includes(gender)}
          onToggle={() => onGenderChange(gender, !selectedGenders.includes(gender))}
          className="min-w-20"
        />
      ))}
    </div>
  );
}

// 服務地區：縣市 chip 換行排列；選了縣市後，該縣市的區域 chip 面板
// 直接顯示在下方（預設全區），不再需要 checkbox + 展開箭頭的雙重操作。
function LocationFilterChips({
  selectedCities,
  districtsByCity,
  onCityChange,
  onDistrictChange,
}: {
  selectedCities: string[];
  /** 以縣市為 scope 的選區狀態：各市「全區」互相獨立、同名區不跨市誤配 */
  districtsByCity: DistrictSelectionByCity;
  onCityChange: (city: string, checked: boolean) => void;
  onDistrictChange: (city: string, district: string, checked: boolean) => void;
}) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {TAIWAN_CITIES.map((city) => (
          <FilterChip
            key={city}
            label={city}
            selected={selectedCities.includes(city)}
            onToggle={() => onCityChange(city, !selectedCities.includes(city))}
          />
        ))}
      </div>
      {selectedCities.map((city) => (
        <div key={city} className="space-y-2 rounded-lg bg-muted/30 p-3">
          <p className="text-sm font-medium">{city}的服務區域</p>
          <div className="flex flex-wrap gap-2">
            <FilterChip
              label="全區"
              selected={cityDistricts(districtsByCity, city).includes('全區')}
              onToggle={() =>
                onDistrictChange(
                  city,
                  '全區',
                  !cityDistricts(districtsByCity, city).includes('全區'),
                )
              }
            />
            {TAIWAN_REGIONS[city]?.map((district) => (
              <FilterChip
                key={district}
                label={district}
                selected={cityDistricts(districtsByCity, city).includes(district)}
                onToggle={() =>
                  onDistrictChange(
                    city,
                    district,
                    !cityDistricts(districtsByCity, city).includes(district),
                  )
                }
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// 載入中骨架屏：對應手機與桌面卡片外形，避免資料到位時版面跳動。各區塊高度以
// Playwright 實測對齊卡片（375px／1280px，差 0px）：名稱一行、類別徽章（坐在行盒裡，
// 上方多 3px）、地區一行；桌機是名稱列、兩行服務介紹、地區。
function MobileCardSkeleton() {
  return (
    <Card className="overflow-hidden">
      <CardContent className="p-0">
        <Skeleton className="aspect-square w-full rounded-none" />
        <div className="flex flex-col gap-1 p-2">
          <Skeleton className="h-5 w-3/4" />
          <Skeleton className="mt-[3px] h-[22px] w-12" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      </CardContent>
    </Card>
  );
}

function DesktopCardSkeleton() {
  return (
    <Card>
      <CardContent className="p-0">
        <Skeleton className="aspect-video w-full rounded-t-lg rounded-b-none" />
        <div className="p-4 space-y-3">
          <div className="flex h-6 items-center justify-between gap-2">
            <Skeleton className="h-5 w-1/2" />
            <Skeleton className="h-[22px] w-16" />
          </div>
          <div className="space-y-2">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </div>
          <Skeleton className="h-5 w-1/3" />
        </div>
      </CardContent>
    </Card>
  );
}

// 手機版資訊卡片：照片 + 名稱 + 類別 + 地區 + 性別，讓手機使用者不必逐一點入
// 也能判斷服務內容與地點（原本只有照片與名字，資訊量遠少於桌面版）。
function MobileServiceProviderCard({ serviceProvider }: { serviceProvider: PublicListingRow }) {
  const displayDistrict = formatDistrict(serviceProvider);
  return (
    <ListingLink id={serviceProvider.id} className="block h-full">
      <Card className="h-full overflow-hidden hover:shadow-md transition-shadow">
        <CardContent className="p-0">
          <div className="relative aspect-square overflow-hidden group">
            <ImageWithFallback
              src={serviceProvider.photos?.[0]}
              alt={serviceProvider.name}
              className="w-full h-full object-cover transition-transform group-hover:scale-105"
            />
            <GenderBadge
              gender={serviceProvider.gender}
              showLabel={false}
              variant="secondary"
              className="absolute top-1.5 left-1.5 text-xs px-1.5 py-0.5 shadow-sm"
            />
          </div>
          <div className="p-2 space-y-1">
            <h3 className="font-medium text-sm line-clamp-1">{serviceProvider.name}</h3>
            <CategoryBadge category={serviceProvider.category} className="text-xs" />
            <div className="flex items-center gap-1 text-xs text-muted-foreground">
              <MapPin className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="line-clamp-1">
                {serviceProvider.city} {displayDistrict}
              </span>
            </div>
          </div>
        </CardContent>
      </Card>
    </ListingLink>
  );
}

// 桌面版完整卡片組件
function ServiceProviderCard({ serviceProvider }: { serviceProvider: PublicListingRow }) {
  const displayDistrict = formatDistrict(serviceProvider);

  return (
    <ListingLink id={serviceProvider.id} className="block h-full">
      <Card className="h-full hover:shadow-lg transition-shadow cursor-pointer">
        <CardContent className="flex h-full flex-col p-0">
          <div className="aspect-video relative overflow-hidden rounded-t-lg">
            <ImageWithFallback
              src={serviceProvider.photos?.[0]}
              alt={serviceProvider.name}
              className="w-full h-full object-cover"
            />
          </div>
          <div className="flex flex-1 flex-col space-y-3 p-4">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-2 flex-1 min-w-0">
                <h3 className="font-semibold line-clamp-1">{serviceProvider.name}</h3>
                {/* 🆕 性别 Badge */}
                <GenderBadge gender={serviceProvider.gender} className="text-xs shrink-0" />
              </div>
              {/* 與名稱同列競爭寬度：徽章 shrink-0，不封頂會把名稱擠到 0 寬 */}
              <CategoryBadge category={serviceProvider.category} className="max-w-[45%]" />
            </div>

            <p className="text-sm text-muted-foreground line-clamp-2">
              {serviceProvider.description}
            </p>

            <div className="mt-auto flex items-center gap-2 text-sm text-muted-foreground">
              <MapPin className="h-4 w-4" />
              <span>
                {serviceProvider.city} {displayDistrict}
              </span>
            </div>
          </div>
        </CardContent>
      </Card>
    </ListingLink>
  );
}
