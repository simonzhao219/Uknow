#!/usr/bin/env python3
"""CI workflow 設定的機械檢查——目前只驗一條規則。

存在理由(2026-07-25 bug 的防線回填):`.github/workflows/` 是 YAML 設定,
既有閘門對它只有「GitHub 願不願意跑」這一層——語意錯誤(設定寫了但不生效)
沒有任何一層會紅。那次的 bug 正是這樣漏網的:`changes` job 的負向 pattern
從加入起就沒作用,而 CI 全綠、沒有任何訊號。

規則 1:dorny/paths-filter 的負向 pattern 必須搭 predicate-quantifier: every
  該 action 的 predicate-quantifier 預設是 `some`——語意是「檔案符合**任一**
  pattern 即視為命中」。於是 `- '**'` 這種全域 pattern 一旦存在,後面的
  `- '!docs/**'` 永遠不會被考慮,filter 對任何變更都回 true。要讓負向排除
  生效,必須明確設 `predicate-quantifier: every`(要求所有 pattern 都成立)。
  這是 dorny 官方文件記載的 exclusion 慣用法。

決策邏輯放在純函式 violations() 裡,好讓表格案例直接驗行為(與 .claude/hooks/
的 decide() 同慣例)。刻意用純文字掃描而不 import yaml——framework-check 的
契約是免依賴安裝,不能假設 runner 上有 PyYAML。

跑法:
  python3 scripts/check-workflows.py              掃 .github/workflows/*.yml
  python3 scripts/check-workflows.py --self-test  跑表格案例(驗檢查器自己)
framework-check.sh 會依序呼叫兩者。
"""

from __future__ import annotations

import datetime
import re
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORKFLOW_DIR = ROOT / ".github" / "workflows"

# step 的起點:`- uses:` 或 `- name:`
STEP_START = re.compile(r"^(\s*)-\s+(uses|name)\s*:")
# 負向 pattern:list item 的值以 ! 開頭(引號可有可無)
NEGATED = re.compile(r"""^\s*-\s*['"]?!""")
MIGRATION_GATE = re.compile(r"scripts/check-remote-migrations\.py")
# 旗標可能在子指令前(`supabase --project-ref x secrets set`),所以 supabase 與子指令之間允許任意非換行字元。
DEPLOY_SENSITIVE = re.compile(r"supabase\b[^\n]*?\b(secrets\s+set|functions\s+deploy)")
STEP_CONDITION = re.compile(r"^\s*(continue-on-error|if)\s*:", re.MULTILINE)
# 讓指令失敗也回 0 的寫法:`|| true`、`||true`、`|| :`、`|| exit 0`、`; true`。
EXIT_SWALLOW = re.compile(r"\|\|\s*(true|:|exit\s+0)\b|;\s*true\b")
QUANTIFIER = re.compile(r"""^\s*predicate-quantifier\s*:\s*['"]?([A-Za-z]+)""")


def _steps(text: str) -> list[str]:
    """把 workflow 文字切成 step 區塊。

    區塊自 `- uses:`/`- name:` 起,止於下一個同縮排的 step 或任何縮排更淺的
    非空行(job 邊界)——不切 job 邊界會把下一個 job 的內容誤算進來。
    """
    lines = text.splitlines()
    blocks: list[str] = []
    current: list[str] | None = None
    indent = 0

    for line in lines:
        m = STEP_START.match(line)
        if m:
            if current is not None:
                blocks.append("\n".join(current))
            current, indent = [line], len(m.group(1))
            continue
        if current is not None:
            stripped = line.strip()
            if stripped and (len(line) - len(line.lstrip())) < indent:
                blocks.append("\n".join(current))
                current = None
                continue
            current.append(line)

    if current is not None:
        blocks.append("\n".join(current))
    return blocks


def violations(text: str) -> list[str]:
    """回傳違規訊息清單(空 list 表示通過)。純函式,無 I/O。"""
    found: list[str] = []

    for block in _steps(text):
        if "dorny/paths-filter" not in block:
            continue

        negated = [ln.strip() for ln in block.splitlines() if NEGATED.match(ln)]
        if not negated:
            continue  # 沒用負向 pattern,quantifier 不影響結果

        quantifier = None
        for ln in block.splitlines():
            m = QUANTIFIER.match(ln)
            if m:
                quantifier = m.group(1)

        if quantifier != "every":
            actual = f"predicate-quantifier: {quantifier}" if quantifier else "未設(預設 some)"
            found.append(
                f"dorny/paths-filter 用了負向 pattern({', '.join(negated)})但 {actual}"
                "——預設的 some 語意是「符合任一 pattern 即命中」,全域 pattern"
                "(如 '**')會先成立,負向排除永遠不被考慮、filter 對任何變更都回"
                " true。修法:在同一個 with: 下加 predicate-quantifier: every。"
            )

    return found


# ============================================================================
# 命名與結構規則(規則 2-7)——完整原則見 .claude/rules/github-actions.md
# ============================================================================

JOB_ID = re.compile(r"^  ([a-z][a-z0-9-]*):\s*$")
CJK = re.compile(r"[\u4e00-\u9fff]")
TITLE_CASE = re.compile(r"^[A-Z][A-Za-z0-9]*( [A-Z(][A-Za-z0-9)/-]*)*$")

# job id 不得只講「跑什麼工具」——工具會換,那一軌要證明的事不會
TOOL_NAMES = {
    "npm-audit", "biome", "eslint", "vitest", "jest", "pytest", "tsc",
    "deno", "playwright", "knip", "shellcheck", "actionlint",
}
# job id 不得是裸形容詞/裸動詞:branch protection 的 check 清單只看得到這串字
BARE_WORDS = {
    "static", "unit", "build", "test", "tests", "lint", "check", "deploy",
    "run", "verify", "e2e", "integration", "release", "publish",
}
# 這些 job id 進了 branch protection 的 required checks,改名要同步改保護規則
FROZEN_JOB_IDS = {"ci-ok"}

# 規則 9:required check 的名字不得被 push run 蓋章(2026-08-07 PR #236 事故)
#        required status check 的鍵是 (commit SHA, check-run 名稱),不綁
#        workflow run。晉升 PR 的 head SHA 就是 develop 的 tip,而那顆 SHA
#        早已被 push run 跑過並蓋上同名的綠 ci-ok。
PUSH_TRIGGER = re.compile(r"^\s+push\s*:\s*$", re.M)

# 規則 8b:schedule 觸發的偵測(縮排開頭的 `schedule:` 行;註解行有 # 前綴
# 不會命中)與頻率依據註記的存在檢查。
# 用固定標籤而不是關鍵字啟發式:標籤難以意外滿足、也難以意外違反,而且
# 自我說明——看到 `頻率依據:` 就知道下面那段在回答什麼問題。
SCHEDULE_TRIGGER = re.compile(r"^\s+schedule\s*:\s*$", re.M)
FREQUENCY_RATIONALE = re.compile(r"頻率依據")

# 規則 11:環境核准閘門 + 排隊式 concurrency = 無限期卡死(2026-08-07 實測)
#         處於 `waiting`(等待部署核准)的 run **仍然占著 concurrency slot**,
#         配上 cancel-in-progress: false,後續 run 會一路排在它後面。沒人按
#         核准就等於部署管線永久停擺,而且沒有任何紅燈——狀態不是 failure,
#         CI 也全綠。兩個鍵各自都合理,是「相乘」才出事,所以要一起看。
ENVIRONMENT_KEY = re.compile(r"^\s+environment\s*:", re.M)
CANCEL_IN_PROGRESS_FALSE = re.compile(r"^\s*cancel-in-progress\s*:\s*false\s*$", re.M)

# 規則 12:`supabase functions deploy` 的 step 必須有退避重試(2026-10-03~05
#         連續 7 次事故,其中一次是正式站)。CLI 打包函式要在 runner 上起
#         Docker、從 public.ecr.aws 匿名拉 edge-runtime 映像;runner 是共用
#         IP,撞上 ECR 的匿名速率限制(`toomanyrequests: Rate exceeded`)時,
#         部署在上傳之前就整支失敗。部署冪等,重試只有好處。
#         判準是「同一個 step 內有 for 迴圈且有 sleep」:沒有 sleep 的迴圈是
#         連環硬打限流,等於沒有重試。
#         2026-10-26 擴及 `supabase start`(api-tests 一天四次死在拉映像:ECR
#         `Data limit exceeded`、ghcr `toomanyrequests`,都在任何測試跑之前)。
FUNCTIONS_DEPLOY = re.compile(r"supabase\s+(?:functions\s+deploy|start)\b")
DEPLOY_ONLY = re.compile(r"supabase\b[^\n]*?\bfunctions\s+deploy\b")
NO_VERIFY_JWT = re.compile(r"--no-verify-jwt(?![\w-])")
QUOTED = re.compile(r"'[^']*'|\"(?:[^\"\\]|\\.)*\"")
TRAILING_COMMENT = re.compile(r"(^|\s)#.*$")


def _deploy_without_jwt_flag(line: str) -> bool:
    """規則 15(b) 的單行判斷:先挖掉引號字串(echo 訊息、--project-ref "${{ … }}")與行尾
    # 註解,剩下的才是指令本體(審查 P2-5);echo 開頭的行不是部署。"""
    body = TRAILING_COMMENT.sub("", QUOTED.sub("''", line)).strip()
    if body.startswith("echo ") or not DEPLOY_ONLY.search(body):
        return False
    return not NO_VERIFY_JWT.search(body)


RETRY_LOOP = re.compile(r"^\s*for\s+\w+\s+in\b", re.M)
SLEEP_CALL = re.compile(r"\bsleep\s+\S")

# 規則 13:`payment_mode: webhook` 必須帶到期日(2026-10-07 事故)
#         webhook 模式攔下往 PayUni 的跳轉、自己簽章注入 notify,從不打 PayUni。
#         PR #275(2026-08-09)為了躲 sandbox 額度上限把晉升閘門「暫時」改成
#         webhook,註解寫「應改回」卻沒有任何東西會提醒——暫時變永久兩個月,
#         上線前沒有任何一條線真的碰 PayUni。到期日讓「暫時」變成會自己紅燈。
WEBHOOK_MODE = re.compile(r"^\s*payment_mode\s*:\s*['\"]?webhook\b")
WEBHOOK_EXPIRY = re.compile(r"暫時至\s*(\d{4}-\d{2}-\d{2})")


def _today() -> datetime.date:
    return datetime.date.today()


def _jobs(text: str) -> list[tuple[str, str]]:
    """切出 (job_id, job 區塊文字)。純文字掃描,不 import yaml。"""
    lines = text.splitlines()
    try:
        start = next(i for i, l in enumerate(lines) if l.rstrip() == "jobs:")
    except StopIteration:
        return []
    out: list[tuple[str, str]] = []
    cur_id: str | None = None
    cur: list[str] = []
    for line in lines[start + 1 :]:
        m = JOB_ID.match(line)
        if m:
            if cur_id:
                out.append((cur_id, "\n".join(cur)))
            cur_id, cur = m.group(1), []
            continue
        if cur_id is not None:
            cur.append(line)
    if cur_id:
        out.append((cur_id, "\n".join(cur)))
    return out


def naming_violations(text: str, filename: str = "<inline>") -> list[str]:
    """workflow 的命名與結構規則。純函式,無 I/O。"""
    found: list[str] = []

    # 規則 2:workflow name 是識別字(workflow_run 以名稱引用、也是 badge URL)
    #        → 英文 Title Case,不得含中文
    for line in text.splitlines():
        if line.startswith("name:"):
            wf = line.split(":", 1)[1].strip()
            if CJK.search(wf):
                found.append(f"workflow name {wf!r} 含中文——它是識別字(workflow_run 以名稱引用),須為英文 Title Case")
            elif not TITLE_CASE.match(wf):
                found.append(f"workflow name {wf!r} 不是 Title Case(每個字首大寫、不用標點)")
            break

    # 規則 3:禁止 workflow 層 permissions
    #        它是**上限**不是預設值,會讓需要更多權限的 job 越權而整個
    #        workflow 拒絕啟動(startup_failure,連 check run 都不建立)。
    for i, line in enumerate(text.splitlines()):
        if line.rstrip() == "permissions:" and not line.startswith(" "):
            found.append(
                "出現 workflow 層 permissions——它是上限而非預設值,"
                "需要 issues: write 之類的 job 會被判越權,整個 workflow 拒絕啟動。"
                "權限一律逐 job 宣告。"
            )
            break

    jobs = _jobs(text)
    for job_id, block in jobs:
        # 規則 4:job id 命名——kebab-case 名詞片語,不得是工具名或裸形容詞/動詞
        if job_id in TOOL_NAMES:
            found.append(f"job id {job_id!r} 是工具名——請改成「這一軌證明了什麼」(例:dependency-audit)")
        elif job_id in BARE_WORDS:
            found.append(f"job id {job_id!r} 是裸形容詞/動詞——branch protection 只顯示這串字,請用名詞片語(例:{job_id}-tests / {job_id}-checks)")

        is_reusable_call = any(l.strip().startswith("uses: ./") for l in block.splitlines())

        # 規則 5:每個 job 都要有 timeout-minutes(呼叫 reusable 的 job 不支援)
        if not is_reusable_call and "timeout-minutes:" not in block:
            found.append(f"job {job_id!r} 缺 timeout-minutes——沒有上限的 job 卡住就是燒滿 6 小時")

        # 規則 6:每個 step 都要有 name
        for bl in _steps(block):
            first = bl.splitlines()[0]
            if re.match(r"^\s*-\s+uses\s*:", first) or re.match(r"^\s*-\s+run\s*:", first):
                found.append(
                    f"job {job_id!r} 有無名 step({first.strip()[:50]})——"
                    "UI 會顯示成 'Run actions/xxx',與真正的閘門混在一起難以判讀"
                )

    # 規則 8b:帶 schedule 的 workflow 必須有「頻率依據」註記
    #        排程頻率是有後果的決定:太密浪費資源、太疏讓問題晚被發現,
    #        而「後果落在哪裡」逐個 workflow 不同(GitHub 分鐘、Supabase
    #        分支時數、外部 API 額度、訊號疲勞…)。依據要留在檔案裡,不是
    #        留在某次對話裡——下一個要改頻率的人只讀得到檔案。
    #        沿革:本檢查原本要求的是「費用註記」,依據是私有 repo 每 job
    #        進位計費(2026-08-07 分鐘數用罄事故);同日 repo 轉為 public、
    #        標準 runner 不再計費,該框架失效而**要求本身仍然成立**,
    #        故泛化為頻率依據。
    if SCHEDULE_TRIGGER.search(text) and not FREQUENCY_RATIONALE.search(text):
        found.append(
            "workflow 帶 schedule 觸發但沒有「頻率依據」註記——排程頻率是"
            "有後果的決定(太密浪費資源、太疏讓問題晚被發現),請在檔頭註解"
            "寫明「頻率依據:<為什麼是這個頻率>」,並點出成本落在哪裡"
            "(GitHub 分鐘 / Supabase 分支 / 外部額度 / 訊號疲勞…)。"
        )

    # 規則 11:用了 environment 的 workflow 不得配 cancel-in-progress: false
    if ENVIRONMENT_KEY.search(text) and CANCEL_IN_PROGRESS_FALSE.search(text):
        found.append(
            "workflow 同時用了 environment(部署核准閘門)與 "
            "cancel-in-progress: false(排隊式 concurrency)——等待核准的 run "
            "仍然占著 concurrency slot,沒人按核准就會把後續每一個部署無限期"
            "擋在後面,而且沒有任何紅燈(狀態不是 failure、CI 也全綠)。"
            "2026-08-07 實測:正式站因此停在 13 天前那一版。"
            "修法:改成 cancel-in-progress: true——新部署淘汰舊部署,"
            "語意上也才真的是「最新的那個贏」。"
        )

    # 規則 12:`supabase functions deploy`／`supabase start` 的 step 必須有退避重試
    #         只看 step 內的非註解行——step 之前的說明註解會被 _steps() 歸給
    #         上一個 step,若提到指令名稱就會誤判。
    for bl in _steps(text):
        code = "\n".join(l for l in bl.splitlines() if not l.lstrip().startswith("#"))
        if FUNCTIONS_DEPLOY.search(code) and not (RETRY_LOOP.search(code) and SLEEP_CALL.search(code)):
            found.append(
                "有 step 執行 supabase functions deploy 或 supabase start 但沒有退避重試——"
                "兩者都要從 registry 匿名拉映像,共用 runner 的 IP 常撞上限流"
                "(`toomanyrequests`、ECR `Data limit exceeded`),在真正的工作開始前就整支"
                "失敗(deploy:2026-10-03~05 連續 7 次,含正式站一次;start:2026-10-26 "
                "api-tests 一天四次)。兩者都冪等,重試無害。"
                "修法:同一個 step 內用 for 迴圈包住指令,失敗時 sleep 後重試"
                "(迴圈沒有 sleep 等於連環硬打限流)。"
            )

    # 規則 15(b):每個 `supabase functions deploy` 必須帶 --no-verify-jwt。config.toml 不再
    #         宣告 verify_jwt(規則 15a),旗標是唯一來源;漏帶＝gateway 驗 JWT,PayUni
    #         回調(不帶 Supabase JWT)全被擋。只看非註解行;反斜線續行視為同一指令。
    for bl in _steps(text):
        code = "\n".join(l for l in bl.splitlines() if not l.lstrip().startswith("#"))
        joined = re.sub(r"\\\n\s*", " ", code)
        if any(_deploy_without_jwt_flag(l) for l in joined.splitlines()):
            found.append(
                "supabase functions deploy 沒帶 --no-verify-jwt——config.toml 不宣告 functions(規則 15a),"
                "旗標是 verify_jwt=false 的唯一來源;漏帶時 gateway 驗 JWT,PayUni 付款回調全被擋。"
            )

    # 規則 14:deploy-supabase.yml 寫 DEPLOY_SHA 或部署 Edge 之前,必須先跑
    #         scripts/check-remote-migrations.py,且那一步不得被改成不擋(W5-62)。
    #         只看非註解行(同規則 12:_steps() 會把 step 前的註解歸給上一個 step)。
    if filename == DEPLOY_GATE_WORKFLOW:
        codes = [
            "\n".join(l for l in bl.splitlines() if not l.lstrip().startswith("#"))
            for bl in _steps(text)
        ]
        gate = next((i for i, c in enumerate(codes) if MIGRATION_GATE.search(c)), None)
        first = next((i for i, c in enumerate(codes) if DEPLOY_SENSITIVE.search(c)), None)
        if first is not None and (gate is None or gate > first):
            found.append(
                "deploy-supabase.yml 在寫 DEPLOY_SHA／部署 Edge 之前沒有先跑 "
                "scripts/check-remote-migrations.py——新 Edge 先於它依賴的 migration 上線時,"
                "建單等 RPC 會全部 500(第 5 波 #514 審查 P2-2、W5-62)。"
                "修法:把確認 step 放在第一個 supabase secrets set／functions deploy 之前。"
            )
        if gate is not None:
            block = codes[gate]
            if STEP_CONDITION.search(block) or EXIT_SWALLOW.search(block):
                found.append(
                    "deploy-supabase.yml 的 migration 確認 step 帶 continue-on-error、if:,或指令以 "
                    "|| true／|| exit 0／; true 吞掉失敗——失敗時部署照樣繼續,這道閘門等於不存在。拿掉它們。"
                )
            if "--project-ref" not in block or "--self-test" in block:
                found.append(
                    "deploy-supabase.yml 的 migration 確認 step 必須帶 --project-ref(比對哪個環境)且不得是 "
                    "--self-test(那只驗檢查器自己,不比對遠端)。"
                )
        if gate is not None and first is not None:
            for i, c in enumerate(codes):
                if i > gate and DEPLOY_SENSITIVE.search(c) and STEP_CONDITION.search(c):
                    found.append(
                        "deploy-supabase.yml 寫 DEPLOY_SHA／部署 Edge 的 step 帶 if:(如 always()、!cancelled())"
                        "——確認 migration 失敗時它仍會執行。拿掉 if:,讓它跟著前一步失敗而停。"
                    )
                    break

    # 規則 13:`payment_mode: webhook` 同一行或上一行必須帶「暫時至 YYYY-MM-DD」且未過期
    lines = text.splitlines()
    for i, line in enumerate(lines):
        if not WEBHOOK_MODE.match(line):
            continue
        context = line + "\n" + (lines[i - 1] if i > 0 else "")
        m = WEBHOOK_EXPIRY.search(context)
        if not m:
            found.append(
                f"第 {i + 1} 行 payment_mode: webhook 沒有到期日——webhook 模式從不打 "
                "PayUni,沒有期限的「暫時」會變永久(PR #275 暫時了兩個月)。"
                "修法:同一行或上一行加「暫時至 YYYY-MM-DD:理由」,或改回 sandbox。"
            )
            continue
        try:
            expiry = datetime.date.fromisoformat(m.group(1))
        except ValueError:
            found.append(f"第 {i + 1} 行 payment_mode: webhook 的到期日 {m.group(1)} 不是合法日期。")
            continue
        if expiry < _today():
            found.append(
                f"第 {i + 1} 行 payment_mode: webhook 已於 {expiry} 到期——"
                "改回 sandbox,或延期並寫理由(更新「暫時至 YYYY-MM-DD」)。"
            )

    # 規則 7:ci.yml 的 ci-ok 必須 needs 全部其他 job
    #        漏一個 = 那一軌不擋合併(2026-07-25 PR #109 就是這樣被 auto-merge 掉的)
    if filename.endswith("ci.yml") and any(j == "ci-ok" for j, _ in jobs):
        ci_ok_block = next(b for j, b in jobs if j == "ci-ok")
        declared = {
            l.strip().lstrip("- ").strip()
            for l in ci_ok_block.splitlines()
            if re.match(r"^\s+-\s+[a-z][a-z0-9-]*\s*$", l)
        }
        others = {j for j, _ in jobs if j != "ci-ok"}
        missing = others - declared
        if missing:
            found.append(
                f"ci-ok 的 needs 漏了 {sorted(missing)}——那幾軌紅了也不會擋合併。"
                "ci-ok 是唯一的 required check,新增 job 必須同步進它的 needs。"
            )

        # 規則 9:ci.yml 同時有 push 觸發時,ci-ok 的 check-run 名稱必須依事件區隔
        #        否則 push run 會在同一顆 SHA 上蓋出一顆同名的綠 ci-ok,而晉升
        #        PR 的 head 正是 develop 的 tip——綠章早在 PR 開啟前就在了,
        #        required check 從頭到尾沒有東西可以擋(PR #236)。
        if PUSH_TRIGGER.search(text):
            name_line = next(
                (l for l in ci_ok_block.splitlines() if re.match(r"^\s+name\s*:", l)), None
            )
            if name_line is None or "pull_request" not in name_line:
                found.append(
                    "ci.yml 有 push: 觸發,但 ci-ok 沒有依事件區隔的 name:——"
                    "push run 會在同一顆 SHA 上蓋出同名的綠 ci-ok,而晉升 PR 的 head "
                    "就是 develop 的 tip,綠章早在 PR 開啟前就在了,required check "
                    "永遠不會 pending。修法:name: ${{ github.event_name == "
                    "'pull_request' && 'ci-ok' || 'ci-ok-push' }}"
                )

        # 規則 10:ci-ok 必須把「晉升 PR 的 journey-full 不得 skipped」寫進匯總
        #         skipped 算通過是為純文件 PR 設計的,但套在 journey-full 上等於
        #         「上線前唯一的真後端閘門沒跑也算過」。這條防它被重構靜默刪掉。
        #         只在真的有 journey-full 這一軌時才適用——沒有那一軌就沒有這個
        #         閘門要保護。比對不分大小寫:表達式寫 github.base_ref、env 名寫
        #         BASE_REF,兩種都算數。
        lowered = ci_ok_block.lower()
        has_journey_job = any(j == "journey-full" for j, _ in jobs)
        if has_journey_job and ("base_ref" not in lowered or "journey-full" not in lowered):
            found.append(
                "ci-ok 的匯總沒有針對晉升 PR 檢查 journey-full——ci-ok 把 skipped "
                "算通過(純文件 PR 需要),套在 journey-full 上就是「上線前唯一的"
                "真後端閘門沒跑也算過」。修法:在匯總 step 加上 base_ref == 'main' "
                "時 needs['journey-full'].result 必須為 success。"
            )

    return found


# --- 表格案例:每筆是 (標籤, workflow 片段, 預期違規數) ---
CASES: list[tuple[str, str, int]] = [
    (
        "負向 pattern + 未設 quantifier → 違規（本次 bug 的形態）",
        """
      - uses: dorny/paths-filter@v3
        id: filter
        with:
          filters: |
            code:
              - '**'
              - '!docs/**'
""",
        1,
    ),
    (
        "負向 pattern + predicate-quantifier: every → 通過",
        """
      - uses: dorny/paths-filter@v3
        id: filter
        with:
          predicate-quantifier: every
          filters: |
            code:
              - '**'
              - '!docs/**'
""",
        0,
    ),
    (
        "負向 pattern + 明確寫 some → 仍違規（明確寫錯也要擋）",
        """
      - uses: dorny/paths-filter@v3
        with:
          predicate-quantifier: 'some'
          filters: |
            code:
              - '**'
              - '!docs/**'
""",
        1,
    ),
    (
        "無負向 pattern → 通過（quantifier 不影響結果）",
        """
      - uses: dorny/paths-filter@v3
        with:
          filters: |
            code:
              - 'src/**'
""",
        0,
    ),
    (
        "不含 paths-filter 的 step → 通過",
        """
      - uses: actions/checkout@v4
      - run: npm ci
""",
        0,
    ),
    (
        "負向 pattern 屬於下一個 job 的 paths-filter，不可跨 job 誤判",
        """
  changes:
    steps:
      - uses: dorny/paths-filter@v3
        with:
          predicate-quantifier: every
          filters: |
            code:
              - '**'
              - '!docs/**'

  build:
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
""",
        0,
    ),
]


# 規則 14 的對象檔名;檔案不存在時規則會靜默失效,所以 scan 要求它存在。
DEPLOY_GATE_WORKFLOW = "deploy-supabase.yml"


def required_workflow_violations(filenames: list[str]) -> list[str]:
    """規則 14 的前提:被管的 workflow 必須存在(改名會讓規則靜默失效)。"""
    if DEPLOY_GATE_WORKFLOW in filenames:
        return []
    return [
        f"找不到 .github/workflows/{DEPLOY_GATE_WORKFLOW}——規則 14(部署前確認 migration)以這個檔名"
        "為對象,改名後規則會靜默失效。改名時同步改 check-workflows.py 的 DEPLOY_GATE_WORKFLOW。"
    ]


# 規則 15 的對象:supabase/config.toml(W7-24;第 8 波 S1)
SUPABASE_CONFIG = ROOT / "supabase" / "config.toml"


def config_violations(text: str) -> list[str]:
    """規則 15(a):config.toml 不得宣告 functions——頂層 `functions`,或任何 `remotes.<env>.functions`。

    Supabase GitHub 整合的 deploy 步驟會部署 config 宣告的函式——push／merge／開 PR
    都會,不經 CI、不經 `production` 核准(R7 P1-1:第 7 波正式站 Edge 早於核准 25 小時
    換版)。不宣告時官方行為是「deploys nothing and finishes with a warning」。
    以 TOML 解析而非 regex(審查 P2-1):`[ functions.api ]`、dotted key
    `functions.api.verify_jwt`、`[remotes.x.functions.api]` 都是合法宣告。tomllib 是
    標準庫(3.11+),不違反免依賴安裝的契約。解析失敗即紅:判斷不了就不放行。
    """
    try:
        data = tomllib.loads(text)
    except tomllib.TOMLDecodeError as e:
        return [f"supabase/config.toml 無法以 TOML 解析({e})——判斷不了有沒有宣告 functions,不放行。"]
    where = []
    if "functions" in data:
        where.append("functions")
    remotes = data.get("remotes")
    if isinstance(remotes, dict):
        where += [f"remotes.{k}.functions" for k, v in remotes.items() if isinstance(v, dict) and "functions" in v]
    if where:
        return [
            f"宣告了 {'、'.join(where)}——Supabase GitHub 整合會在 push／merge／開 PR 時直接部署它,"
            "繞過 deploy-supabase.yml 的 CI 綠燈與 production 核准(R7 P1-1)。"
            "拿掉整段;verify_jwt 由 workflow 的 --no-verify-jwt 旗標表達(規則 15b)。"
        ]
    return []


CONFIG_CASES: list[tuple[str, str, int]] = [
    ("只有 project_id → 通過", 'project_id = "abc"\n', 0),
    ("宣告 [functions.api] → 違規(R7 P1-1 事故形態)", 'project_id = "abc"\n\n[functions.api]\nverify_jwt = false\n', 1),
    ("縮排的 [functions.x] 一樣算宣告 → 違規", '  [functions.other]\n  enabled = true\n', 1),
    ("註解掉的宣告與說明文字 → 通過", '# [functions.api] 已拿掉,見規則 15\n# functions 由 workflow 部署\n', 0),
    ("[edge_runtime] 等其他段 → 通過(本規則只管 functions 宣告)", '[edge_runtime]\npolicy = "per_worker"\n', 0),
    # 審查 P2-1:regex 漏掉的寫法——一律以 TOML 解析判斷
    ("方括號內有空白 [ functions.api ] → 違規", '[ functions.api ]\nverify_jwt = false\n', 1),
    ("[functions] 下寫 dotted key api.verify_jwt → 違規", '[functions]\napi.verify_jwt = false\n', 1),
    ("頂層 dotted key functions.api.verify_jwt → 違規", 'functions.api.verify_jwt = false\n', 1),
    (
        "[remotes.<env>.functions.<slug>] → 違規(官方 remotes 可帶 functions,整合照樣部署)",
        '[remotes.production]\nproject_id = "abc"\n\n[remotes.production.functions.api]\nverify_jwt = false\n',
        1,
    ),
    ("remotes 只有 project_id 等非 functions 設定 → 通過", '[remotes.develop]\nproject_id = "xyz"\n', 0),
    ("TOML 解析失敗 → 違規(判斷不了就不放行)", '[functions.api\nverify_jwt = false\n', 1),
]


REQUIRED_CASES: list[tuple[str, list[str], int]] = [
    ("deploy-supabase.yml 存在 → 通過", ["ci.yml", "deploy-supabase.yml"], 0),
    ("deploy-supabase.yml 被改名或刪除 → 違規", ["ci.yml", "deploy-edge.yml"], 1),
]


def self_test() -> int:
    failures: list[str] = []
    for label, names, want in REQUIRED_CASES:
        got = len(required_workflow_violations(names))
        if got != want:
            failures.append(f"  FAIL: {label} — 預期 {want} 筆違規,實得 {got}")
    for label, text, want in CONFIG_CASES:
        got = len(config_violations(text))
        if got != want:
            failures.append(f"  FAIL: {label} — 預期 {want} 筆違規,實得 {got}")
    for label, snippet, want in CASES:
        got = len(violations(snippet))
        if got != want:
            failures.append(f"  FAIL: {label} — 預期 {want} 筆違規,實得 {got}")

    for label, snippet, fname, want in NAMING_CASES:
        got = len(naming_violations(snippet, fname))
        if got != want:
            failures.append(f"  FAIL: {label} — 預期 {want} 筆違規,實得 {got}")

    if failures:
        print("check-workflows 表格案例未過:")
        print("\n".join(failures))
        return 1
    print(
        f"check-workflows self-test: OK（"
        f"{len(CASES) + len(NAMING_CASES) + len(REQUIRED_CASES) + len(CONFIG_CASES)} 條案例）"
    )
    return 0


def scan() -> int:
    if not WORKFLOW_DIR.is_dir():
        return 0  # 沒有 workflow 目錄視為通過

    fail = 0
    names = [p.name for p in WORKFLOW_DIR.glob("*.yml")] + [p.name for p in WORKFLOW_DIR.glob("*.yaml")]
    for msg in required_workflow_violations(names):
        print(f"FAIL: {msg}")
        fail = 1
    if SUPABASE_CONFIG.is_file():
        for msg in config_violations(SUPABASE_CONFIG.read_text(encoding="utf-8")):
            print(f"FAIL: {SUPABASE_CONFIG.relative_to(ROOT)}: {msg}")
            fail = 1
    for path in sorted(WORKFLOW_DIR.glob("*.yml")) + sorted(WORKFLOW_DIR.glob("*.yaml")):
        text = path.read_text(encoding="utf-8")
        for msg in list(violations(text)) + naming_violations(text, path.name):
            print(f"FAIL: {path.relative_to(ROOT)}: {msg}")
            fail = 1

    if fail == 0:
        print("check-workflows: OK")
    return fail



def _r14(
    gate_at: int | None,
    comment_only: bool = False,
    extra: str = "",
    suffix: str = "",
    gate_args: str = "--project-ref x --max-wait 600",
    secrets_extra: str = "",
    secrets_cmd: str = "supabase secrets set --project-ref x A=b",
) -> str:
    """規則 14 案例用的 deploy workflow 片段。gate_at＝確認 step 插在第幾個敏感 step 之前
    (0＝secrets set 之前、1＝secrets set 之後 deploy 之前、None＝沒有)。"""
    gate = (
        "      - name: 確認 migration 已套用\n" + extra
        + "        run: python3 scripts/check-remote-migrations.py " + gate_args
        + suffix + "\n"
    )
    secrets = "      - name: 寫入 sha\n" + secrets_extra + "        run: " + secrets_cmd + "\n"
    if comment_only:
        secrets = "      # 之後要先跑 scripts/check-remote-migrations.py\n" + secrets
    deploy = (
        "      - name: 部署\n        run: |\n"
        "          for attempt in 1 2 3; do\n"
        "            supabase functions deploy api --project-ref x --no-verify-jwt && exit 0\n"
        "            sleep 30\n"
        "          done\n"
    )
    order = [secrets, deploy]
    if gate_at is not None:
        order.insert(gate_at, gate)
    return (
        "name: Deploy Thing\njobs:\n"
        "  deploy-edge-function:\n    timeout-minutes: 25\n    steps:\n"
        "      - name: 取出程式碼\n        uses: actions/checkout@v4\n" + "".join(order)
    )


# --- 命名規則的表格案例:每筆是 (標籤, workflow 片段, 檔名, 預期違規數) ---
NAMING_CASES: list[tuple[str, str, str, int]] = [
    ("workflow name 含中文 → 違規", "name: 持續整合\njobs:\n", "x.yml", 1),
    ("workflow name 非 Title Case → 違規", "name: ci pipeline\njobs:\n", "x.yml", 1),
    ("workflow name Title Case → 通過", "name: Security Audit\njobs:\n", "x.yml", 0),
    (
        "workflow 層 permissions → 違規(PR #114:整個 workflow 拒絕啟動)",
        "name: CI\npermissions:\n  contents: read\njobs:\n",
        "x.yml",
        1,
    ),
    (
        "job id 是工具名 → 違規",
        "name: CI\njobs:\n  npm-audit:\n    timeout-minutes: 5\n    steps:\n      - name: a\n        run: b\n",
        "x.yml",
        1,
    ),
    (
        "job id 是裸形容詞 → 違規",
        "name: CI\njobs:\n  static:\n    timeout-minutes: 5\n    steps:\n      - name: a\n        run: b\n",
        "x.yml",
        1,
    ),
    (
        "job id 是名詞片語 → 通過",
        "name: CI\njobs:\n  static-checks:\n    timeout-minutes: 5\n    steps:\n      - name: a\n        run: b\n",
        "x.yml",
        0,
    ),
    (
        "job 缺 timeout-minutes → 違規",
        "name: CI\njobs:\n  static-checks:\n    steps:\n      - name: a\n        run: b\n",
        "x.yml",
        1,
    ),
    (
        "無名 step → 違規",
        "name: CI\njobs:\n  static-checks:\n    timeout-minutes: 5\n    steps:\n      - uses: actions/checkout@v4\n",
        "x.yml",
        1,
    ),
    (
        "ci-ok 漏掉某一軌 → 違規(PR #109 的事故形態)",
        (
            "name: CI\njobs:\n"
            "  unit-tests:\n    timeout-minutes: 5\n    steps:\n      - name: a\n        run: b\n"
            "  e2e-tests:\n    timeout-minutes: 5\n    steps:\n      - name: a\n        run: b\n"
            "  ci-ok:\n    timeout-minutes: 5\n    needs:\n      - unit-tests\n"
            "    steps:\n      - name: a\n        run: b\n"
        ),
        "ci.yml",
        1,
    ),
    (
        "ci-ok needs 完整 → 通過",
        (
            "name: CI\njobs:\n"
            "  unit-tests:\n    timeout-minutes: 5\n    steps:\n      - name: a\n        run: b\n"
            "  e2e-tests:\n    timeout-minutes: 5\n    steps:\n      - name: a\n        run: b\n"
            "  ci-ok:\n    timeout-minutes: 5\n    needs:\n      - unit-tests\n      - e2e-tests\n"
            "    steps:\n      - name: a\n        run: b\n"
        ),
        "ci.yml",
        0,
    ),
    (
        "schedule 觸發但無頻率依據註記 → 違規",
        (
            "name: Nightly Sweep\n"
            "on:\n  schedule:\n    - cron: '0 18 * * *'\njobs:\n"
            "  data-sweep:\n    timeout-minutes: 5\n    steps:\n      - name: a\n        run: b\n"
        ),
        "x.yml",
        1,
    ),
    (
        "schedule 觸發且有頻率依據註記 → 通過",
        (
            "name: Nightly Sweep\n"
            "# 頻率依據:每天一次。掃出來的東西要人接手,日級節奏接得住;\n"
            "# 成本落在下游 API 額度而不是 runner。\n"
            "on:\n  schedule:\n    - cron: '0 18 * * *'\njobs:\n"
            "  data-sweep:\n    timeout-minutes: 5\n    steps:\n      - name: a\n        run: b\n"
        ),
        "x.yml",
        0,
    ),
    (
        "只寫費用註記、沒寫頻率依據 → 違規(2026-08-07 轉 public 後,"
        "光講計費分鐘不再是有效依據)",
        (
            "name: Nightly Sweep\n"
            "# 費用:每天 1 次 × 1 分 ≈ 30 分/月。\n"
            "on:\n  schedule:\n    - cron: '0 18 * * *'\njobs:\n"
            "  data-sweep:\n    timeout-minutes: 5\n    steps:\n      - name: a\n        run: b\n"
        ),
        "x.yml",
        1,
    ),
    (
        "無 schedule 的 workflow 不要求頻率依據註記 → 通過",
        (
            "name: CI\n"
            "on:\n  pull_request:\n    branches: [develop]\njobs:\n"
            "  unit-tests:\n    timeout-minutes: 5\n    steps:\n      - name: a\n        run: b\n"
        ),
        "x.yml",
        0,
    ),
    # --- 規則 11:2026-08-07 正式站停擺 13 天的事故形態 ---
    (
        "environment + cancel-in-progress: false → 違規",
        (
            "name: Deploy Thing\n"
            "concurrency:\n  group: deploy\n  cancel-in-progress: false\njobs:\n"
            "  deploy-edge-function:\n    timeout-minutes: 5\n"
            "    environment:\n      name: production\n"
            "    steps:\n      - name: a\n        run: b\n"
        ),
        "x.yml",
        1,
    ),
    (
        "environment + cancel-in-progress: true → 通過",
        (
            "name: Deploy Thing\n"
            "concurrency:\n  group: deploy\n  cancel-in-progress: true\njobs:\n"
            "  deploy-edge-function:\n    timeout-minutes: 5\n"
            "    environment:\n      name: production\n"
            "    steps:\n      - name: a\n        run: b\n"
        ),
        "x.yml",
        0,
    ),
    (
        "cancel-in-progress: false 但沒有 environment → 通過"
        "(排隊本身沒問題,與核准閘門相乘才卡死)",
        (
            "name: Journey Scheduled\n"
            "# 頻率依據:每週一次。\n"
            "on:\n  schedule:\n    - cron: '0 18 * * 6'\n"
            "concurrency:\n  group: journey\n  cancel-in-progress: false\njobs:\n"
            "  journey-suite:\n    timeout-minutes: 90\n"
            "    steps:\n      - name: a\n        run: b\n"
        ),
        "x.yml",
        0,
    ),
    # --- 規則 12:ECR 限流造成部署失敗的事故形態(2026-10-03~05,7 次) ---
    (
        "supabase functions deploy 沒有重試 → 違規(ECR 限流的事故形態)",
        (
            "name: Deploy Thing\njobs:\n"
            "  deploy-edge-function:\n    timeout-minutes: 5\n    steps:\n"
            "      - name: 部署 Edge Function\n        run: |\n"
            "          supabase functions deploy api --project-ref x --no-verify-jwt\n"
        ),
        "x.yml",
        1,
    ),
    (
        "supabase functions deploy 包在 for 迴圈且失敗時 sleep → 通過",
        (
            "name: Deploy Thing\njobs:\n"
            "  deploy-edge-function:\n    timeout-minutes: 5\n    steps:\n"
            "      - name: 部署 Edge Function\n        run: |\n"
            "          for attempt in 1 2 3; do\n"
            "            supabase functions deploy api --project-ref x --no-verify-jwt && exit 0\n"
            "            sleep 30\n"
            "          done\n"
            "          exit 1\n"
        ),
        "x.yml",
        0,
    ),
    (
        "有 for 迴圈但沒有 sleep → 違規(連環硬打限流等於沒有重試)",
        (
            "name: Deploy Thing\njobs:\n"
            "  deploy-edge-function:\n    timeout-minutes: 5\n    steps:\n"
            "      - name: 部署 Edge Function\n        run: |\n"
            "          for attempt in 1 2 3; do\n"
            "            supabase functions deploy api --project-ref x --no-verify-jwt && exit 0\n"
            "          done\n"
            "          exit 1\n"
        ),
        "x.yml",
        1,
    ),
    (
        "supabase start 沒有重試 → 違規(api-tests 拉映像限流的事故形態)",
        (
            "name: CI\njobs:\n"
            "  api-tests:\n    timeout-minutes: 20\n    steps:\n"
            "      - name: 啟動本地 Supabase\n        run: supabase start -x studio\n"
        ),
        "x.yml",
        1,
    ),
    (
        "supabase start 包在 for 迴圈且失敗時 sleep → 通過",
        (
            "name: CI\njobs:\n"
            "  api-tests:\n    timeout-minutes: 20\n    steps:\n"
            "      - name: 啟動本地 Supabase\n        run: |\n"
            "          for attempt in 1 2 3 4; do\n"
            "            supabase start -x studio && exit 0\n"
            "            sleep 30\n"
            "          done\n"
            "          exit 1\n"
        ),
        "x.yml",
        0,
    ),
    (
        "step 之前的註解提到指令名稱,不可誤判給上一個 step → 通過",
        (
            "name: Deploy Thing\njobs:\n"
            "  deploy-edge-function:\n    timeout-minutes: 5\n    steps:\n"
            "      - name: 寫入 sha\n        run: echo ok\n"
            "      # 接著的 supabase functions deploy 會讀到這個 sha\n"
            "      - name: 煙霧測試\n        run: curl -sS https://example.test/health\n"
        ),
        "x.yml",
        0,
    ),
    # --- 規則 15(b):config.toml 不再宣告 verify_jwt,旗標是唯一來源(第 8 波 S1) ---
    (
        "supabase functions deploy 沒帶 --no-verify-jwt → 違規(PayUni 回調不帶 JWT,會被 gateway 擋)",
        (
            "name: Deploy Thing\njobs:\n"
            "  deploy-edge-function:\n    timeout-minutes: 5\n    steps:\n"
            "      - name: 部署 Edge Function\n        run: |\n"
            "          for attempt in 1 2 3; do\n"
            "            supabase functions deploy api --use-api --project-ref x && exit 0\n"
            "            sleep 30\n"
            "          done\n"
        ),
        "x.yml",
        1,
    ),
    (
        "旗標換行寫在下一行(反斜線續行)→ 通過",
        (
            "name: Deploy Thing\njobs:\n"
            "  deploy-edge-function:\n    timeout-minutes: 5\n    steps:\n"
            "      - name: 部署 Edge Function\n        run: |\n"
            "          for attempt in 1 2 3; do\n"
            "            supabase functions deploy api --use-api \\\n"
            "              --project-ref x --no-verify-jwt && exit 0\n"
            "            sleep 30\n"
            "          done\n"
        ),
        "x.yml",
        0,
    ),
    (
        "只有註解提到 --no-verify-jwt、指令本身沒帶 → 違規",
        (
            "name: Deploy Thing\njobs:\n"
            "  deploy-edge-function:\n    timeout-minutes: 5\n    steps:\n"
            "      - name: 部署 Edge Function\n        run: |\n"
            "          # 記得 --no-verify-jwt\n"
            "          for attempt in 1 2 3; do\n"
            "            supabase functions deploy api --project-ref x && exit 0\n"
            "            sleep 30\n"
            "          done\n"
        ),
        "x.yml",
        1,
    ),
    # 審查 P2-5:行尾註解與 echo／引號字串
    (
        "旗標只在行尾註解裡 → 違規(漏判)",
        (
            "name: Deploy Thing\njobs:\n"
            "  deploy-edge-function:\n    timeout-minutes: 5\n    steps:\n"
            "      - name: 部署 Edge Function\n        run: |\n"
            "          for attempt in 1 2 3; do\n"
            "            supabase functions deploy api --project-ref x && exit 0  # 不帶 --no-verify-jwt\n"
            "            sleep 30\n"
            "          done\n"
        ),
        "x.yml",
        1,
    ),
    (
        "echo 訊息裡提到 supabase functions deploy → 通過(誤擋)",
        (
            "name: Deploy Thing\njobs:\n"
            "  deploy-edge-function:\n    timeout-minutes: 5\n    steps:\n"
            "      - name: 部署 Edge Function\n        run: |\n"
            "          for attempt in 1 2 3; do\n"
            "            supabase functions deploy api --project-ref x --no-verify-jwt && exit 0\n"
            "            echo \"::warning::supabase functions deploy api 失敗,重試\"\n"
            "            sleep 30\n"
            "          done\n"
        ),
        "x.yml",
        0,
    ),
    (
        "旗標拼成 --no-verify-jwtx → 違規(要完整旗標)",
        (
            "name: Deploy Thing\njobs:\n"
            "  deploy-edge-function:\n    timeout-minutes: 5\n    steps:\n"
            "      - name: 部署 Edge Function\n        run: |\n"
            "          for attempt in 1 2 3; do\n"
            "            supabase functions deploy api --project-ref x --no-verify-jwtx && exit 0\n"
            "            sleep 30\n"
            "          done\n"
        ),
        "x.yml",
        1,
    ),
    # --- 規則 13:webhook 模式必須帶未過期的到期日(2026-10-07) ---
    (
        "payment_mode: webhook 沒有到期日 → 違規(PR #275 暫時變永久的形態)",
        "name: CI\njobs:\n    with:\n      payment_mode: webhook\n",
        "x.yml",
        1,
    ),
    (
        "payment_mode: webhook 同一行帶未過期日期 → 通過",
        "name: CI\njobs:\n    with:\n      payment_mode: webhook  # 暫時至 2999-01-01:額度未恢復\n",
        "x.yml",
        0,
    ),
    (
        "payment_mode: webhook 上一行帶未過期日期 → 通過",
        "name: CI\njobs:\n    with:\n      # 暫時至 2999-01-01:額度未恢復\n      payment_mode: webhook\n",
        "x.yml",
        0,
    ),
    (
        "payment_mode: webhook 日期已過期 → 違規",
        "name: CI\njobs:\n    with:\n      payment_mode: webhook  # 暫時至 2000-01-01:額度未恢復\n",
        "x.yml",
        1,
    ),
    (
        "payment_mode: sandbox 與說明文字提到 webhook → 不適用規則 13",
        "name: CI\njobs:\n    with:\n      payment_mode: sandbox\n        description: 'webhook=簽章注入備援'\n",
        "x.yml",
        0,
    ),
    # --- 規則 9／10:PR #236 的事故形態 ---
    (
        "ci.yml 有 push 觸發但 ci-ok 無事件區隔 name → 違規(PR #236 的事故形態)",
        (
            "name: CI\n"
            "on:\n  pull_request:\n    branches: [main]\n  push:\n    branches: [main]\njobs:\n"
            "  journey-full:\n    timeout-minutes: 5\n    steps:\n      - name: a\n        run: b\n"
            "  ci-ok:\n    timeout-minutes: 5\n    needs:\n      - journey-full\n"
            "    steps:\n      - name: a\n        run: |\n"
            "          [ \"$BASE_REF\" = main ] && echo journey-full\n"
        ),
        "ci.yml",
        1,
    ),
    (
        "ci.yml 有 push 觸發且 ci-ok 有事件區隔 name → 通過",
        (
            "name: CI\n"
            "on:\n  pull_request:\n    branches: [main]\n  push:\n    branches: [main]\njobs:\n"
            "  journey-full:\n    timeout-minutes: 5\n    steps:\n      - name: a\n        run: b\n"
            "  ci-ok:\n"
            "    name: ${{ github.event_name == 'pull_request' && 'ci-ok' || 'ci-ok-push' }}\n"
            "    timeout-minutes: 5\n    needs:\n      - journey-full\n"
            "    steps:\n      - name: a\n        run: |\n"
            "          [ \"$BASE_REF\" = main ] && echo journey-full\n"
        ),
        "ci.yml",
        0,
    ),
    (
        "ci.yml 無 push 觸發 → 不要求事件區隔 name（規則 9 不適用）",
        (
            "name: CI\n"
            "on:\n  pull_request:\n    branches: [main]\njobs:\n"
            "  journey-full:\n    timeout-minutes: 5\n    steps:\n      - name: a\n        run: b\n"
            "  ci-ok:\n    timeout-minutes: 5\n    needs:\n      - journey-full\n"
            "    steps:\n      - name: a\n        run: |\n"
            "          [ \"$BASE_REF\" = main ] && echo journey-full\n"
        ),
        "ci.yml",
        0,
    ),
    (
        "ci-ok 沒有晉升 PR 的 journey-full 強制條款 → 違規(規則 10)",
        (
            "name: CI\n"
            "on:\n  pull_request:\n    branches: [main]\njobs:\n"
            "  journey-full:\n    timeout-minutes: 5\n    steps:\n      - name: a\n        run: b\n"
            "  ci-ok:\n    timeout-minutes: 5\n    needs:\n      - journey-full\n"
            "    steps:\n      - name: a\n        run: echo ok\n"
        ),
        "ci.yml",
        1,
    ),
    # --- 規則 14:部署前確認 migration 已套用(W5-62;第 6 波 S6) ---
    (
        "deploy-supabase.yml:確認 migration 的 step 在 secrets set 之前 → 通過",
        _r14(gate_at=0),
        "deploy-supabase.yml",
        0,
    ),
    (
        "deploy-supabase.yml:確認 step 排在寫 DEPLOY_SHA 之後 → 違規",
        _r14(gate_at=1),
        "deploy-supabase.yml",
        1,
    ),
    (
        "deploy-supabase.yml:沒有確認 migration 的 step → 違規",
        _r14(gate_at=None),
        "deploy-supabase.yml",
        1,
    ),
    (
        "deploy-supabase.yml:只有註解提到腳本、沒有真的呼叫 → 違規(註解歸屬盲點)",
        _r14(gate_at=None, comment_only=True),
        "deploy-supabase.yml",
        1,
    ),
    (
        "deploy-supabase.yml:確認 step 帶 continue-on-error → 違規",
        _r14(gate_at=0, extra="        continue-on-error: true\n"),
        "deploy-supabase.yml",
        1,
    ),
    (
        "deploy-supabase.yml:確認 step 帶 if: → 違規",
        _r14(gate_at=0, extra="        if: github.event_name == 'never'\n"),
        "deploy-supabase.yml",
        1,
    ),
    (
        "deploy-supabase.yml:確認指令後接 || true → 違規",
        _r14(gate_at=0, suffix=" || true"),
        "deploy-supabase.yml",
        1,
    ),
    (
        "deploy-supabase.yml:確認指令後接 ||true(無空格) → 違規",
        _r14(gate_at=0, suffix=" ||true"),
        "deploy-supabase.yml",
        1,
    ),
    (
        "deploy-supabase.yml:確認指令後接 || exit 0 → 違規",
        _r14(gate_at=0, suffix=" || exit 0"),
        "deploy-supabase.yml",
        1,
    ),
    (
        "deploy-supabase.yml:確認指令後接 ; true → 違規",
        _r14(gate_at=0, suffix="; true"),
        "deploy-supabase.yml",
        1,
    ),
    (
        "deploy-supabase.yml:確認指令沒帶 --project-ref → 違規(不知道比對哪個環境)",
        _r14(gate_at=0, gate_args="--max-wait 600"),
        "deploy-supabase.yml",
        1,
    ),
    (
        "deploy-supabase.yml:確認指令只跑 --self-test → 違規(沒有比對遠端)",
        _r14(gate_at=0, gate_args="--self-test --project-ref x"),
        "deploy-supabase.yml",
        1,
    ),
    (
        "deploy-supabase.yml:敏感 step 帶 if: always() → 違規(確認失敗仍會寫 sha)",
        _r14(gate_at=0, secrets_extra="        if: always()\n"),
        "deploy-supabase.yml",
        1,
    ),
    (
        "deploy-supabase.yml:旗標在子指令前的 secrets set 也算敏感 step → 違規",
        _r14(gate_at=1, secrets_cmd="supabase --project-ref x secrets set A=b"),
        "deploy-supabase.yml",
        1,
    ),
    (
        "其他 workflow(journey 拋棄式分支)沒有確認 step → 不適用規則 14",
        _r14(gate_at=None),
        "journey.yml",
        0,
    ),
]

if __name__ == "__main__":
    sys.exit(self_test() if "--self-test" in sys.argv[1:] else scan())
