// 득템 일지 기록 로직: DOM·localStorage 없이 배열만 다루는 순수 함수 모음.
const DropLog = (() => {
  const byDateDesc = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
  const isEntry = (x) => x && ["id", "date", "bossKey", "itemName"].every((k) => typeof x[k] === "string");
  const isEntryList = (v) => Array.isArray(v) && v.every(isEntry);

  // 시트 스크립트(sheet-script.js applyOps)와 같은 규칙. 못 쓰는 항목은 null.
  function normalizeEntry(x) {
    if (!isEntry(x)) return null;
    const s = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
    const id = s(x.id, 100), bossKey = s(x.bossKey, 100), itemName = s(x.itemName, 200);
    if (!id || !bossKey || !itemName || !/^\d{4}-\d{2}-\d{2}$/.test(x.date)) return null;
    return { id, date: x.date, bossKey, difficulty: s(x.difficulty, 200), itemName,
      itemId: Number.isInteger(x.itemId) ? x.itemId : null, character: s(x.character, 200), memo: s(x.memo, 500) };
  }

  function addEntry(entries, input) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date || "")) throw new Error("날짜를 YYYY-MM-DD로 적어 주세요.");
    if (!input.bossKey) throw new Error("보스를 골라 주세요.");
    const itemName = (input.itemName || "").trim();
    if (!itemName) throw new Error("아이템 이름이 비어 있습니다.");
    const entry = {
      id: crypto.randomUUID(),
      date: input.date,
      bossKey: input.bossKey,
      difficulty: input.difficulty || "",
      itemName,
      itemId: input.itemId ?? null,
      character: (input.character || "").trim(),
      memo: (input.memo || "").trim(),
    };
    const clean = normalizeEntry(entry);
    if (!clean) throw new Error("기록할 수 없는 내용입니다.");
    return [...entries, clean];
  }

  const removeEntry = (entries, id) => entries.filter((e) => e.id !== id);

  function filterEntries(entries, { bossKey, character } = {}) {
    return entries
      .filter((e) => (!bossKey || e.bossKey === bossKey) && (!character || e.character === character))
      .sort(byDateDesc);
  }

  function groupByDate(entries) {
    const groups = [];
    // 복사본을 뒤집고 정렬하면(정렬은 안정적) 같은 날 안에서는 나중에 기록한 것이 앞에 온다
    for (const e of [...entries].reverse().sort(byDateDesc)) {
      const last = groups[groups.length - 1];
      if (last && last.date === e.date) last.entries.push(e);
      else groups.push({ date: e.date, entries: [e] });
    }
    return groups;
  }

  function countByItem(entries) {
    const counts = new Map();
    for (const e of entries) counts.set(e.itemName, (counts.get(e.itemName) || 0) + 1);
    return [...counts].map(([itemName, count]) => ({ itemName, count })).sort((a, b) => b.count - a.count);
  }

  function parseStored(text) {
    if (text == null) return { entries: [], broken: false };
    try {
      const v = JSON.parse(text);
      if (isEntryList(v)) return { entries: v, broken: false };
    } catch (_) { /* 깨진 값 */ }
    return { entries: [], broken: true };
  }

  function parseImport(text) {
    let v;
    try { v = JSON.parse(text); } catch (_) { /* 아래에서 거절 */ }
    const list = isEntryList(v) ? v.map(normalizeEntry) : null;
    if (!list || list.includes(null)) throw new Error("득템 일지 파일이 아닙니다.");
    return list;
  }

  function mergeEntries(existing, incoming) {
    const ids = new Set(existing.map((e) => e.id));
    return [...existing, ...incoming.filter((e) => !ids.has(e.id))];
  }

  // ── 구글 시트 동기화: 아직 시트가 확인하지 않은 변경(pending)을 다루는 순수 함수 ──
  const pendingAfterAdd = (pending, entry) => [...pending, { type: "add", entry }];
  // 취소된 add가 이미 시트에 닿았을 수 있으니 remove는 항상 쌓는다(시트에서는 없어도 무해)
  const pendingAfterRemove = (pending, id) =>
    [...pending.filter((op) => !(op.type === "add" && op.entry.id === id)), { type: "remove", id }];
  function applyPending(entries, pending) {
    let out = entries.slice();
    for (const op of pending) {
      if (op.type === "add" && !out.some((e) => e.id === op.entry.id)) out.push(op.entry);
      else if (op.type === "remove") out = out.filter((e) => e.id !== op.id);
    }
    return out;
  }
  // 시트 답을 화면 목록에 반영한다. 시트가 받지 않은 기록(방금 add로 보냈거나 보낼 수 없는 것)은 이 브라우저에 남긴다.
  // 보내지 않았는데 시트에 없는 기록은 시트·다른 PC에서 지운 것이라 dropped로 센다.
  function mergeSheetAnswer(local, sheetEntries, sentOps, pendingAfter) {
    const sheetIds = new Set(sheetEntries.map((e) => e.id));
    const sentAdds = new Set(sentOps.filter((o) => o.type === "add").map((o) => o.entry.id));
    const sentRemoves = new Set(sentOps.filter((o) => o.type === "remove").map((o) => o.id));
    const later = new Set(pendingAfter.map((o) => (o.type === "add" ? o.entry.id : o.id)));
    const entries = applyPending(sheetEntries, pendingAfter);
    let keptLocalOnly = 0, dropped = 0;
    for (const e of local) {
      if (sheetIds.has(e.id) || sentRemoves.has(e.id) || later.has(e.id)) continue;
      const n = normalizeEntry(e);
      if (!n || sentAdds.has(n.id)) { entries.push(e); keptLocalOnly++; } else dropped++;
    }
    return { entries, keptLocalOnly, dropped };
  }

  const isSheetUrl = (t) => /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(t);

  return { mergeSheetAnswer, normalizeEntry, pendingAfterAdd, pendingAfterRemove, applyPending, isSheetUrl, addEntry, removeEntry, filterEntries, groupByDate, countByItem, parseStored, parseImport, mergeEntries };
})();

if (typeof module !== "undefined") module.exports = DropLog; else window.DropLog = DropLog;
