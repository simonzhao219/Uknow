#!/usr/bin/env python3
"""docs/plans/ 只該留 friction-log.md 與明確宣告保留的檔——規劃檔生命週期的機械檢查。

存在理由:CLAUDE.md 的〈規劃檔生命週期:鷹架,不是文件〉已經寫明
「`docs/plans/` 平常只該有 `friction-log.md`」與「落檔的在 PR 前刪除」,
但沒有任何一層在執行。2026-09-01 盤點時躺著三個目錄,其中兩個的檔案裡
自己寫著「本檔可以結案」「五組全部修完,不要重做」——工作做完了,就是
收尾時沒刪。與 check-document-naming.py 的存在理由同源:訂了規則卻沒有
閘門,等於沒訂。

留著的代價不是難看。CLAUDE.md 自己講了:舊 plan 描述的是「當初想做什麼」,
會被誤當成規格——**比沒有文件更糟**。而內容刪除不等於遺失:
`git show <hash>:docs/plans/<slug>/plan.md` 永遠取得回,PR 也是紀錄。

## 為什麼需要豁免機制(這支的設計重點)

第一版沒有豁免,直接把「不是 friction-log 就是鷹架」寫死。**那個版本會刪掉
`upline-pairing-lines/rules.md`** —— 它是 M4/M6/M7(樹結構規則)在另一包 plan
誕生前的唯一落腳處,檔頭寫著「不得刪除」,friction-log 2026-08-02 還有一條
「跨包存活義務」的正式裁決(第 4 輪架構視角 P1)。一個為了防止「舊文件被
誤當成規格」而寫的閘門,第一版差點刪掉一份真正的規則單一事實來源。

所以豁免不是補丁,是這條規則本來就有的例外,只是從來沒有被寫下來。豁免用
**機器可讀的標記**而不是靠讀中文散文判斷——`.claude/rules/document-writing.md`
已經記過教訓:關鍵字比對分不出語意,硬擋只會製造假陽性。

## 波次裁決表:反方向的檢查

業主 2026-12-24 裁決:每一波 `launch-wave-<N>/plan.md` 的裁決表收尾時保留,
跨專案總索引會直接連過去。所以這支除了抓「該刪沒刪」,也抓「不該刪卻刪了」:
從第 10 波(裁決當時還在的最早一波)到現存最大波號,每一波的 plan.md 都要在;
已有下一波的,還要至少留著一列裁決(`| W<N>-x`)。最新一波可能剛開、還沒有
裁決,只要求檔案存在。

決策邏輯放在純函式裡,好讓表格案例直接驗行為(與 check-document-naming.py、
check-workflows.py、check-test-names.py、.claude/hooks/ 的 decide() 同慣例)。
刻意不 import 任何第三方套件——framework-check 的契約是免依賴安裝。

跑法:
  python3 scripts/check-plans-scaffold.py              掃 docs/plans/
  python3 scripts/check-plans-scaffold.py --self-test  跑表格案例(驗檢查器自己)
framework-check.sh 會依序呼叫兩者。
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PLANS_DIR = ROOT / "docs" / "plans"

# friction-log 是 C 級長期記憶(框架 meta 迴路的單一彙整點),不是鷹架。
ALLOWED = {"friction-log.md"}

# 宣告「這份不是施工鷹架,不要依生命週期清掉」的標記。放在檔案任一行即可,
# 冒號後面寫理由與退場條件——寫得出退場條件,才不會變成永久豁免。
KEEP_MARKER = "<!-- plans-keep:"


# 裁決表保留的起點:更早的波次在業主裁決前就已依舊流程刪除。
FIRST_KEPT_WAVE = 10
WAVE_DIR = re.compile(r"^launch-wave-(\d+)$")


def missing_rulings(wave_plans: dict[int, str | None]) -> list[str]:
    """回傳裁決表遺失的波次說明。輸入是波號 → plan.md 內文(目錄在但檔案不在為 None)。"""
    kept = [n for n in wave_plans if n >= FIRST_KEPT_WAVE]
    if not kept:
        return []
    latest = max(kept)
    problems: list[str] = []
    for n in range(FIRST_KEPT_WAVE, latest + 1):
        text = wave_plans.get(n)
        path = f"docs/plans/launch-wave-{n}/plan.md"
        if text is None:
            problems.append(f"{path} 不存在")
        elif n < latest and not re.search(rf"^\| *W{n}-\d+", text, re.MULTILINE):
            problems.append(f"{path} 沒有任何 W{n}-x 裁決")
    return problems


def has_keep_marker(text: str) -> bool:
    return KEEP_MARKER in text


def offending_entries(names: list[str], kept: set[str]) -> list[str]:
    """回傳不該留在 docs/plans/ 的項目名(已排序,穩定輸出)。

    只看**頂層**項目名:整個 <slug>/ 目錄是一個鷹架單位,逐檔報會讓一個
    未清理的規劃書噴出五六行雜訊,訊息反而變難讀。
    """
    return sorted(
        n for n in names if n not in ALLOWED and n not in kept and not n.startswith(".")
    )


CASES: list[tuple[str, list[str], set[str], list[str]]] = [
    ("只有 friction-log → 通過", ["friction-log.md"], set(), []),
    ("空目錄 → 通過", [], set(), []),
    ("殘留的 fix 鷹架 → 違規", ["friction-log.md", "fix-foo"], set(), ["fix-foo"]),
    ("宣告保留的目錄 → 通過", ["friction-log.md", "keepme"], {"keepme"}, []),
    (
        "一個宣告保留、一個沒有 → 只報沒宣告的",
        ["friction-log.md", "keepme", "stale"],
        {"keepme"},
        ["stale"],
    ),
    (
        "多個殘留 → 全部列出且排序穩定",
        ["friction-log.md", "zeta", "alpha"],
        set(),
        ["alpha", "zeta"],
    ),
    ("散落的 md 檔也算鷹架 → 違規", ["friction-log.md", "notes.md"], set(), ["notes.md"]),
    ("隱藏檔(.gitkeep 等)不管 → 通過", ["friction-log.md", ".gitkeep"], set(), []),
]

MARKER_CASES: list[tuple[str, str, bool]] = [
    ("有標記 → 認得", "前言\n<!-- plans-keep: M4/M6/M7 的唯一落腳處 -->\n內文", True),
    ("沒有標記 → 不認", "# 一般的規劃書\n\n## 1. 背景", False),
    ("只有中文散文說不要刪 → 不認(語意比對不可靠)", "> ⚠️ 本檔不得刪除", False),
]

_W10 = "| # | 題 | 裁決 |\n|---|---|---|\n| W10-1 | 範圍 | 甲 |"

RULING_CASES: list[tuple[str, dict[int, str | None], int]] = [
    ("沒有任何波次 → 通過", {}, 0),
    ("只有裁決前的舊波次 → 不管", {9: None}, 0),
    ("舊波有裁決、最新波還沒有裁決 → 通過", {10: _W10, 11: "# 剛開"}, 0),
    ("中間整個目錄被刪 → 違規", {10: _W10, 12: "# 剛開"}, 1),
    ("最早一波被刪 → 違規", {11: "# 剛開"}, 1),
    ("目錄還在但 plan.md 被刪 → 違規", {10: None, 11: "# 剛開"}, 1),
    ("plan.md 還在但裁決表被清空 → 違規", {10: "# 已結案", 11: "# 剛開"}, 1),
    ("只在內文提到裁決編號、沒有表格列 → 違規", {10: "見 W10-1", 11: "# 剛開"}, 1),
]


def self_test() -> int:
    failures: list[str] = []
    for label, names, kept, want in CASES:
        got = offending_entries(names, kept)
        if got != want:
            failures.append(f"  FAIL: {label} — 預期 {want},實得 {got}")

    for label, text, want in MARKER_CASES:
        got = has_keep_marker(text)
        if got != want:
            failures.append(f"  FAIL: {label} — 預期 {want},實得 {got}")

    for label, plans, count in RULING_CASES:
        got = missing_rulings(plans)
        if len(got) != count:
            failures.append(f"  FAIL: {label} — 預期 {count} 項,實得 {got}")

    if failures:
        print("check-plans-scaffold 表格案例未過:")
        print("\n".join(failures))
        return 1
    total = len(CASES) + len(MARKER_CASES) + len(RULING_CASES)
    print(f"check-plans-scaffold self-test: OK（{total} 條案例）")
    return 0


def _declares_keep(entry: Path) -> bool:
    """目錄內任一 .md(或該檔本身)帶標記,整個項目就豁免。"""
    files = entry.rglob("*.md") if entry.is_dir() else [entry]
    for f in files:
        try:
            if has_keep_marker(f.read_text(encoding="utf-8")):
                return True
        except (OSError, UnicodeDecodeError):
            continue
    return False


def _wave_plans(entries: list[Path]) -> dict[int, str | None]:
    plans: dict[int, str | None] = {}
    for e in entries:
        m = WAVE_DIR.match(e.name)
        if m:
            plan = e / "plan.md"
            plans[int(m.group(1))] = plan.read_text(encoding="utf-8") if plan.is_file() else None
    return plans


def scan() -> int:
    if not PLANS_DIR.is_dir():
        return 0  # 沒有 docs/plans 視為通過

    entries = sorted(PLANS_DIR.iterdir(), key=lambda p: p.name)
    kept = {e.name for e in entries if _declares_keep(e)}
    offenders = offending_entries([e.name for e in entries], kept)

    lost = missing_rulings(_wave_plans(entries))

    if lost:
        print("FAIL: 波次裁決表收尾時要保留(業主 2026-12-24,見 docs/README.md〈慣例〉):")
        for problem in lost:
            print(f"  {problem}")
        print("從刪除前的 commit 取回:git log --diff-filter=D -- <path>")
        if offenders:
            print("")

    if not offenders:
        if lost:
            return 1
        print("check-plans-scaffold: OK")
        return 0

    print("FAIL: docs/plans/ 只該留 friction-log.md,以下是未清理的施工鷹架:")
    for name in offenders:
        print(f"  docs/plans/{name}")
    print("")
    print("規劃檔是鷹架不是文件(見 CLAUDE.md〈規劃檔生命週期〉):")
    print("  1. 值得長期保存的決策**升級**進規格書／架構文件／friction-log")
    print("  2. 其餘隨 commit 刪掉——內容不會消失,")
    print("     `git show <hash>:docs/plans/<slug>/plan.md` 永遠取得回,PR 也是紀錄")
    print("留著的代價:舊 plan 描述的是「當初想做什麼」,會被誤當成規格——")
    print("那比沒有文件更糟。")
    print("")
    print(f"若這份**不是**鷹架(例如某規則在別處誕生前的唯一落腳處),在檔案裡加一行:")
    print(f"  {KEEP_MARKER} 為什麼要留、什麼條件下可以刪 -->")
    print("寫得出退場條件,豁免才不會變成永久居留。")
    return 1


if __name__ == "__main__":
    sys.exit(self_test() if "--self-test" in sys.argv[1:] else scan())
