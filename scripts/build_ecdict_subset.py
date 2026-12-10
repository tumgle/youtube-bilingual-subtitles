#!/usr/bin/env python3
"""
Build a compact offline English-Chinese dictionary JSON from ECDICT (ecdict.csv)
for browser extension IndexedDB import.

Output format (public/assets/ecdict-common.json):
{
  "version": "1.0.0",
  "entries": {
    "word": ["phonetic", "translation"],
    ...
  },
  "lemmas": {
    "went": "go",
    "studies": "study",
    ...
  }
}
"""
import csv
import json
import os
import re
import sys

INPUT_CSV = sys.argv[1] if len(sys.argv) > 1 else "/tmp/ecdict.csv"
OUTPUT_JSON = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "public",
    "assets",
    "ecdict-common.json",
)

# Common English phrasal verbs & idioms to guarantee availability offline
CURATED_PHRASES = {
    "give up": ["", "v. 放弃；戒除；投降；认输"],
    "take care of": ["", "v. 照顾；照料；处理；负责"],
    "look forward to": ["", "v. 期待；盼望"],
    "figure out": ["", "v. 弄清楚；想出；计算出；理解"],
    "turn out": ["", "v. 结果是；证明是；出席；关掉"],
    "come up with": ["", "v. 想出；提出（计划、想法等）"],
    "get rid of": ["", "v. 摆脱；除去；处理掉"],
    "make sense": ["", "v. 有意义；讲得通；合情合理"],
    "in terms of": ["", "prep. 就……而言；在……方面"],
    "as well as": ["", "conj. 以及；除……之外还；和……一样好"],
    "a lot of": ["", "det. 许多；大量"],
    "kind of": ["", "adv. 有点儿；稍微；某种程度上"],
    "sort of": ["", "adv. 有点儿；几分；可以说是"],
    "at least": ["", "adv. 至少；起码"],
    "at all": ["", "adv. 根本；完全；究竟"],
    "after all": ["", "adv. 毕竟；终究"],
    "by the way": ["", "adv. 顺便说一下"],
    "in fact": ["", "adv. 事实上；实际上"],
    "of course": ["", "adv. 当然；自然"],
    "right now": ["", "adv. 现在；立刻；马上"],
    "so far": ["", "adv. 到目前为止；迄今"],
    "for example": ["", "adv. 例如"],
    "such as": ["", "prep. 例如；诸如"],
    "even though": ["", "conj. 尽管；即使"],
    "as soon as": ["", "conj. 一……就……"],
    "no longer": ["", "adv. 不再"],
    "used to": ["", "v. 过去常常；习惯于"],
    "be able to": ["", "v. 能够；会"],
    "have to": ["", "v. 必须；不得不"],
    "going to": ["", "v. 将要；打算"],
    "find out": ["", "v. 查明；发现；弄清楚"],
    "pick up": ["", "v. 捡起；接载；学会；好转"],
    "set up": ["", "v. 建立；设立；安排；安装"],
    "work out": ["", "v. 锻炼；解决；算出；进展顺利"],
    "point out": ["", "v. 指出；指明"],
    "carry out": ["", "v. 执行；实施；贯彻"],
    "bring up": ["", "v. 提出（话题）；抚养；呕吐"],
    "end up": ["", "v. 最终成为；结果落得"],
    "show up": ["", "v. 出现；露面"],
    "break down": ["", "v. 出故障；分解；崩溃；细分"],
    "put off": ["", "v. 推迟；拖延；使反感"],
    "run out of": ["", "v. 用完；耗尽"],
    "keep up with": ["", "v. 跟上；与……保持同步"],
    "catch up": ["", "v. 赶上；叙旧"],
    "hang out": ["", "v. 闲逛；待在一起"],
    "check out": ["", "v. 查看；结账离开；检验"],
    "deal with": ["", "v. 处理；应付；涉及"],
    "depend on": ["", "v. 取决于；依赖；依靠"],
    "focus on": ["", "v. 专注于；聚焦于"],
    "lead to": ["", "v. 导致；通向"],
    "pay attention to": ["", "v. 注意；关注"],
    "take advantage of": ["", "v. 利用；占……的便宜"],
    "take place": ["", "v. 发生；举行"],
    "take part in": ["", "v. 参加；参与"],
    "make sure": ["", "v. 确保；弄清楚"],
    "get along": ["", "v. 相处融洽；进展"],
    "go through": ["", "v. 经历；仔细检查；通过"],
    "look for": ["", "v. 寻找；期待"],
    "look after": ["", "v. 照顾；照料"],
    "look up": ["", "v. 查阅；抬头看；好转"],
    "turn on": ["", "v. 打开（开关、设备）"],
    "turn off": ["", "v. 关闭（开关、设备）"],
    "wake up": ["", "v. 醒来；唤醒"],
    "grow up": ["", "v. 长大；成长"],
    "give in": ["", "v. 屈服；让步；交上"],
    "move on": ["", "v. 继续前进；换话题；往前看"],
    "hold on": ["", "v. 等一下；抓紧；坚持住"],
    "come across": ["", "v. 偶然遇到；给人……印象"],
    "get over": ["", "v. 克服；从……中恢复"],
    "pass away": ["", "v. 去世；消逝"],
    "in order to": ["", "prep. 为了"],
    "instead of": ["", "prep. 代替；而不是"],
    "because of": ["", "prep. 因为；由于"],
    "according to": ["", "prep. 根据；按照"],
    "due to": ["", "prep. 由于；因为"],
    "rather than": ["", "conj. 而不是"],
    "as long as": ["", "conj. 只要"],
}


def parse_int(val):
    try:
        return int(val)
    except (ValueError, TypeError):
        return 0


def clean_translation(trans):
    if not trans:
        return ""
    # Replace escaped \n with actual newline, strip redundant [网络] lines if others exist
    trans = trans.replace("\\n", "\n").strip()
    lines = [ln.strip() for ln in trans.splitlines() if ln.strip()]
    non_web = [ln for ln in lines if not ln.startswith("[网络]")]
    if non_web:
        lines = non_web
    # Cap overly verbose entries to keep bundle lean
    result = "\n".join(lines[:5])
    if len(result) > 260:
        result = result[:257] + "..."
    return result


def is_valid_headword(word):
    if not word or len(word) > 36:
        return False
    # Allow letters, spaces (phrases), hyphens, apostrophes
    return bool(re.match(r"^[A-Za-z][A-Za-z'\-\s]*[A-Za-z]$|^[A-Za-z]$", word))


def main():
    if not os.path.exists(INPUT_CSV):
        print(f"Error: {INPUT_CSV} not found", file=sys.stderr)
        sys.exit(1)

    entries = {}
    lemmas = {}

    with open(INPUT_CSV, "r", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            raw_word = (row.get("word") or "").strip()
            if not is_valid_headword(raw_word):
                continue
            word = raw_word.lower()

            trans = clean_translation(row.get("translation") or "")
            if not trans:
                continue

            phonetic = (row.get("phonetic") or "").strip()
            collins = parse_int(row.get("collins"))
            oxford = parse_int(row.get("oxford"))
            tag = (row.get("tag") or "").strip()
            bnc = parse_int(row.get("bnc"))
            frq = parse_int(row.get("frq"))
            exchange = (row.get("exchange") or "").strip()

            is_phrase = " " in word
            # Selection criteria for common subset (~28k-38k high-value entries):
            # 1. Oxford 3000 or Collins 1..5 or any Chinese exam tag (zk/gk/cet4/cet6/ky/toefl/ielts/gre)
            # 2. High frequency in BNC (1..20000) or FRQ (1..20000)
            # 3. Important inflected words that point to a lemma via exchange '0:'
            keep = False
            if oxford == 1 or collins >= 1 or bool(tag):
                keep = True
            elif (0 < bnc <= 20000) or (0 < frq <= 20000):
                keep = True
            elif is_phrase and ((0 < bnc <= 30000) or (0 < frq <= 30000) or collins >= 1 or bool(tag)):
                keep = True

            # Parse exchange field for lemma mappings
            # ECDICT exchange format:
            # 0:lemma (base form of this word), p:past, d:past_participle, i:ing, 3:3rd_person, r:comp, t:sup, s:plural
            if exchange:
                parts = exchange.split("/")
                base_lemma = None
                inflections = []
                for p in parts:
                    if ":" not in p:
                        continue
                    k, v = p.split(":", 1)
                    v = v.strip().lower()
                    if not v or not re.match(r"^[a-z\-']+$", v):
                        continue
                    if k == "0" and v != word:
                        base_lemma = v
                    elif k in ("p", "d", "i", "3", "r", "t", "s") and v != word:
                        inflections.append(v)

                if base_lemma and (keep or bnc > 0 or frq > 0):
                    lemmas.setdefault(word, base_lemma)
                if keep:
                    for infl in inflections:
                        if infl != word:
                            lemmas.setdefault(infl, word)

            if keep:
                # Prefer lowercase headword or keep existing if exact lowercase already stored
                if word not in entries or raw_word == word:
                    entries[word] = [phonetic, trans]

    # Merge curated phrases
    for phrase, val in CURATED_PHRASES.items():
        if phrase not in entries:
            entries[phrase] = val

    # Prune lemmas whose target base word isn't in entries
    pruned_lemmas = {
        infl: base
        for infl, base in lemmas.items()
        if base in entries and infl != base
    }

    os.makedirs(os.path.dirname(OUTPUT_JSON), exist_ok=True)
    payload = {
        "version": "1.0.0",
        "entries": entries,
        "lemmas": pruned_lemmas,
    }
    with open(OUTPUT_JSON, "w", encoding="utf-8") as out:
        json.dump(payload, out, ensure_ascii=False, separators=(",", ":"))

    size_mb = os.path.getsize(OUTPUT_JSON) / (1024 * 1024)
    print(
        f"Generated {OUTPUT_JSON}: {len(entries)} entries, {len(pruned_lemmas)} lemma mappings ({size_mb:.2f} MB)"
    )


if __name__ == "__main__":
    main()
