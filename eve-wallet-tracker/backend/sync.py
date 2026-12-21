"""定时同步入口：刷新 token → 拉取余额/流水 → 归类统计 → 写回 wallets.json 与 history.json。

在 GitHub Actions 中由 cron 定时执行；也可本地 `python -m backend.sync` 手动跑一次。
"""
import datetime
import json
import os

from backend import classify, config, crypto, esi

UTC = datetime.timezone.utc
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
SECRETS_PATH = os.path.join(ROOT, "secrets", "characters.enc")
DATA_DIR = os.path.join(ROOT, "docs", "data")
WALLETS_PATH = os.path.join(DATA_DIR, "wallets.json")
HISTORY_PATH = os.path.join(DATA_DIR, "history.json")


def _iso(dt: datetime.datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def load_characters() -> list:
    if not os.path.exists(SECRETS_PATH):
        return []
    plain = crypto.decrypt(open(SECRETS_PATH, "rb").read(), config.enc_key())
    return json.loads(plain).get("characters", [])


def save_characters(chars: list) -> None:
    os.makedirs(os.path.dirname(SECRETS_PATH), exist_ok=True)
    data = json.dumps({"characters": chars}, ensure_ascii=False)
    with open(SECRETS_PATH, "wb") as f:
        f.write(crypto.encrypt(data.encode("utf-8"), config.enc_key()))


def process_character(c: dict, bound_ids: set, since_iso: str, day: str) -> dict:
    name = c.get("name") or str(c["character_id"])
    result = {"character_id": c["character_id"], "name": name, "ok": False, "day": day}

    try:
        tokens = esi.refresh_token(c["refresh_token"])
    except Exception as e:
        result["error"] = f"刷新 token 失败（需重新绑定）: {e}"
        return result
    # 关键：保存轮换出的新 refresh_token
    c["refresh_token"] = tokens["refresh_token"]
    access = tokens["access_token"]

    try:
        balance = esi.get_balance(access, c["character_id"])
        journal = esi.get_journal_since(access, c["character_id"], since_iso)
    except Exception as e:
        result["error"] = f"拉取 ESI 失败: {e}"
        return result

    income = 0
    expense = 0
    by_cat = {}
    entries = []
    for e in journal:
        amount = e.get("amount", 0)
        internal = classify.is_internal(e, bound_ids)
        cat = classify.category(e.get("ref_type", ""))
        if not internal:
            if amount > 0:
                income += amount
            elif amount < 0:
                expense += amount
            b = by_cat.setdefault(cat, {"income": 0, "expense": 0, "count": 0})
            b["count"] += 1
            if amount > 0:
                b["income"] += amount
            elif amount < 0:
                b["expense"] += amount
        entries.append({
            "date": e.get("date"),
            "ref_type": e.get("ref_type"),
            "amount": amount,
            "balance": e.get("balance"),
            "description": e.get("description") or e.get("reason") or "",
            "category": cat,
            "internal": internal,
            "second_party_id": e.get("second_party_id"),
        })

    entries.sort(key=lambda x: x.get("date") or "", reverse=True)
    result.update({
        "ok": True,
        "balance": balance,
        "income": income,
        "expense": expense,
        "net": income + expense,
        "by_category": by_cat,
        "journal": entries,
    })
    return result


def update_history(payload: dict) -> None:
    history = []
    if os.path.exists(HISTORY_PATH):
        try:
            history = json.load(open(HISTORY_PATH, encoding="utf-8"))
        except Exception:
            history = []
    if not isinstance(history, list):
        history = []
    day = payload["date"]
    s = payload["summary"]
    history = [h for h in history if h.get("date") != day]
    history.append({**s, "date": day})
    history.sort(key=lambda h: h.get("date", ""))
    with open(HISTORY_PATH, "w", encoding="utf-8") as f:
        json.dump(history, f, ensure_ascii=False, indent=2)


def write_payload(payload: dict) -> None:
    os.makedirs(DATA_DIR, exist_ok=True)
    with open(WALLETS_PATH, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)


def main() -> None:
    now = datetime.datetime.now(UTC)
    day = now.strftime("%Y-%m-%d")
    since_iso = day + "T00:00:00Z"

    characters = load_characters()
    if not characters:
        print("尚未绑定任何角色。请先在本地运行 `python -m backend.bind` 完成首次绑定。")
        write_payload({
            "generated_at": _iso(now), "date": day,
            "summary": {"balance": 0, "income": 0, "expense": 0, "net": 0,
                        "character_count": 0, "ok_count": 0},
            "characters": [],
        })
        return

    bound_ids = {c["character_id"] for c in characters}
    results = [process_character(c, bound_ids, since_iso, day) for c in characters]

    # 写回轮换后的 refresh_token
    save_characters(characters)

    for r in results:
        if r.get("ok"):
            print(f"[ok]  {r['name']:<24} 余额={r['balance']:>16,}  净额={r['net']:>+14,}")
        else:
            print(f"[ERR] {r.get('name','?'):<24} {r.get('error')}")

    ok_results = [r for r in results if r.get("ok")]
    summary = {
        "balance": sum(r["balance"] for r in ok_results),
        "income": sum(r["income"] for r in ok_results),
        "expense": sum(r["expense"] for r in ok_results),
        "net": sum(r["net"] for r in ok_results),
        "character_count": len(results),
        "ok_count": len(ok_results),
    }
    payload = {"generated_at": _iso(now), "date": day, "summary": summary, "characters": results}
    write_payload(payload)
    update_history(payload)
    print(f"已写入 docs/data/wallets.json（{len(ok_results)}/{len(results)} 个角色成功）")


if __name__ == "__main__":
    main()
