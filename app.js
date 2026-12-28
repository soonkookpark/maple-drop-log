// 화면: 카탈로그(window.CATALOG)와 기록 로직(window.DropLog)을 localStorage·DOM에 잇는다.
// 사용자가 넣은 글은 textContent로만 넣는다.
(() => {
  const KEY = "maple-drop-log.v1";
  const SAVE_FAIL = "저장하지 못했습니다. 내보내기로 백업해 주세요.";
  const HINT = "아이템을 고르면 기록할 수 있습니다.";
  const URL_KEY = "maple-drop-log.sheet-url";
  const PENDING_KEY = "maple-drop-log.pending";
  const WEEKDAYS = "일월화수목금토";
  const NEXON_KEY = "maple-drop-log.nexon-key"; // 이 브라우저 밖으로 내보내지 않는다(내보내기·시트·로그·오류 문구 모두)
  const CHARS_KEY = "maple-drop-log.characters";
  const NEXON = "https://open.api.nexon.com";

  const bosses = (window.CATALOG && window.CATALOG.bosses) || null;
  const bossByKey = new Map((bosses || []).map((b) => [b.key, b]));
  const iconById = new Map();
  for (const b of bosses || []) for (const d of b.drops) if (d.itemId != null && d.icon) iconById.set(d.itemId, d.icon);

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const today = () => new Date().toLocaleDateString("sv-SE"); // 내 컴퓨터 날짜로 YYYY-MM-DD
  const bossName = (key) => (bossByKey.get(key) || {}).name || key;

  // 지금 고른 것. item: { name, itemId } | "custom" | null
  const pick = { bossKey: "", difficulty: "", item: null };
  let entries = load();
  let saveFailed = false; // 마지막 기록 저장이 실패했으면 메모리가 저장소보다 최신이다
  let pendingFailed = false; // 보낼 변경 목록도 마찬가지
  let sheetUrl = validUrl(readStore(URL_KEY));
  let pending = readPending();
  let syncing = false, dirty = false;
  let lastSync = "", lastTry = 0;
  let defaultDate = ""; // 화면이 날짜 칸에 직접 넣은 오늘 날짜
  let chars = DropLog.parseStoredCharacters(readStore(CHARS_KEY));
  let busy = false; // 넥슨 API를 부르는 중

  function validUrl(u) { return DropLog.isSheetUrl(u || "") ? u : ""; }
  function readStore(key) {
    try { return localStorage.getItem(key); } catch (_) { return null; }
  }
  function readPending() {
    try {
      const v = JSON.parse(readStore(PENDING_KEY) || "[]");
      return Array.isArray(v) ? v.filter((op) => op && (op.type === "remove" ? typeof op.id === "string" : op.type === "add" && op.entry && typeof op.entry.id === "string")) : [];
    } catch (_) { return []; }
  }
  // 저장에 성공하면 true. 실패해도 메모리에는 남는다.
  function savePending() {
    try { localStorage.setItem(PENDING_KEY, JSON.stringify(pending)); pendingFailed = false; } catch (_) { pendingFailed = true; }
    syncBanner();
    return !pendingFailed;
  }
  function syncBanner() {
    if (saveFailed || pendingFailed) showBanner(SAVE_FAIL);
    else if ($("banner").textContent === SAVE_FAIL) showBanner("");
  }

  function showBanner(text) {
    $("banner").textContent = text;
    $("banner").hidden = !text;
  }

  function load() {
    let raw = null;
    try { raw = localStorage.getItem(KEY); } catch (_) { /* 저장소를 못 쓰면 빈 일지 */ }
    const { entries: list, broken } = DropLog.parseStored(raw);
    if (broken) {
      // 원본을 옮겨 둔 뒤에만 지운다. 옮기기에 실패하면 원본을 그대로 둔다.
      try { localStorage.setItem(KEY + ".broken", raw); localStorage.removeItem(KEY); } catch (_) { /* 그대로 둠 */ }
      showBanner("저장된 기록을 읽지 못해 빈 일지로 열었습니다. 원본은 따로 보관했습니다.");
    }
    return list;
  }

  // 다른 탭이 남긴 기록을 덮어쓰지 않도록, 바꾸기 직전에 저장소를 다시 읽는다.
  // 읽지 못했거나 깨졌으면 메모리에 있는 것을 그대로 쓴다.
  function refresh() {
    sheetUrl = validUrl(readStore(URL_KEY)); // 다른 탭에서 연결·해제했을 수 있다
    if (saveFailed || pendingFailed) return; // 저장 못 한 기록·변경을 저장소 내용으로 덮어쓰지 않는다
    pending = sheetUrl ? readPending() : [];
    try {
      const { entries: list, broken } = DropLog.parseStored(localStorage.getItem(KEY));
      if (!broken) entries = list;
    } catch (_) { /* 메모리 그대로 */ }
  }

  function commit(next) {
    entries = next;
    try {
      localStorage.setItem(KEY, JSON.stringify(entries));
      saveFailed = false;
    } catch (_) {
      saveFailed = true;
    }
    syncBanner();
    renderLog();
    renderCounts();
    renderCharacters();
  }

  // ── 기록하기 ──
  function radio(name, value, checked, onChange) {
    const input = el("input", "sr-only");
    input.type = "radio";
    input.name = name;
    input.value = value;
    input.checked = checked;
    input.addEventListener("change", onChange);
    return input;
  }

  function tile(input, icon, name, iconClass, extraClass) {
    const label = el("label", extraClass ? `tile ${extraClass}` : "tile");
    label.append(input);
    if (icon) {
      const img = el("img", iconClass);
      img.src = icon;
      img.alt = "";
      img.addEventListener("error", () => img.remove()); // 아이콘 파일이 없으면 이름만
      label.append(img);
    }
    label.append(el("span", "tile-name", name));
    return label;
  }

  function renderBosses() {
    if (!bosses) {
      $("no-catalog").hidden = false;
      $("boss-free-wrap").hidden = false;
      $("pick-hint").hidden = true;
      renderItems();
      return;
    }
    $("boss-list").append(...bosses.map((b) =>
      tile(radio("boss", b.key, false, () => selectBoss(b)), b.icon, b.name, "boss-icon")));
  }

  function selectBoss(b) {
    pick.bossKey = b.key;
    pick.difficulty = b.difficulties[0] || "";
    pick.item = null;
    $("pick-hint").hidden = true;
    $("diff-field").hidden = b.difficulties.length === 0;
    $("diff-list").replaceChildren(...b.difficulties.map((d, i) => {
      const label = el("label");
      label.append(radio("difficulty", d, i === 0, () => { pick.difficulty = d; renderItems(); }), el("span", null, d));
      return label;
    }));
    renderItems();
  }

  function renderItems() {
    const b = bossByKey.get(pick.bossKey);
    const drops = b ? b.drops.filter((d) => d.difficulties.includes(pick.difficulty)) : [];
    // 난이도를 바꿔도 같은 아이템이 있으면 고른 채로 둔다
    if (pick.item && pick.item !== "custom" && !drops.some((d) => d.name === pick.item.name)) pick.item = null;

    const tiles = drops.map((d) => tile(
      radio("item", d.name, !!pick.item && pick.item.name === d.name, () => setItem({ name: d.name, itemId: d.itemId })),
      d.icon, d.name, "item-icon"));
    tiles.push(tile(radio("item", "", pick.item === "custom", () => setItem("custom")), null, "직접 입력", null, "tile-custom"));
    $("item-list").replaceChildren(...tiles);
    $("no-drops").hidden = !b || drops.length > 0;
    $("item-field").hidden = false;
    setItem(pick.item, false);
  }

  function setItem(item, focus = true) {
    pick.item = item;
    $("custom-wrap").hidden = item !== "custom";
    if (item === "custom" && focus) $("custom-name").focus();
    $("submit").disabled = !item;
    $("submit-hint").textContent = item ? "" : HINT;
  }

  $("record-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (!pick.item) return;
    const custom = pick.item === "custom";
    let next;
    refresh();
    try {
      next = DropLog.addEntry(entries, {
        date: $("date").value,
        bossKey: bosses ? pick.bossKey : $("boss-free").value.trim(),
        difficulty: pick.difficulty,
        itemName: custom ? $("custom-name").value : pick.item.name,
        itemId: custom ? null : pick.item.itemId,
        character: $("character").value,
        memo: $("memo").value,
      });
    } catch (e) {
      $("record-error").textContent = e.message;
      return;
    }
    $("record-error").textContent = "";
    commit(next);
    const added = next[next.length - 1];
    queue((p) => addAll(p, [added]));
    // 보스·난이도·날짜·캐릭터는 이어서 쓰도록 두고, 아이템과 메모만 비운다
    pick.item = null;
    $("custom-name").value = "";
    $("memo").value = "";
    renderItems();
    $("submit-hint").textContent = `방금 남긴 기록: ${added.itemName} (${added.date})`;
  });

  // ── 일지 ──
  function dayLabel(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
    const [y, m, d] = date.split("-").map(Number);
    return `${y}년 ${m}월 ${d}일 (${WEEKDAYS[new Date(y, m - 1, d).getDay()]})`;
  }

  function row(e) {
    const li = el("li", "row");
    const iconBox = el("span", "row-icon");
    const icon = iconById.get(e.itemId);
    if (icon) {
      const img = el("img");
      img.src = icon;
      img.alt = "";
      img.addEventListener("error", () => img.remove());
      iconBox.append(img);
    }
    const text = el("div");
    text.append(el("p", "row-name", e.itemName));
    const where = e.difficulty ? `${bossName(e.bossKey)} ${e.difficulty}` : bossName(e.bossKey);
    const meta = el("p", "row-meta", where);
    if (e.character) {
      meta.append(" · ");
      const c = chars.find((x) => x.name === e.character && x.image);
      if (c) meta.append(charImg(c, "mini"));
      meta.append(e.character);
    }
    text.append(meta);
    if (e.memo) text.append(el("p", "row-memo", e.memo));

    const del = el("button", "btn-text", "삭제");
    del.type = "button";
    del.setAttribute("aria-label", `${e.itemName} 기록 삭제`);
    del.addEventListener("click", () => {
      if (!confirm("이 기록을 지울까요?")) return;
      const at = [...document.querySelectorAll("#log-list .row .btn-text")].indexOf(del);
      refresh();
      commit(DropLog.removeEntry(entries, e.id));
      queue((p) => DropLog.pendingAfterRemove(p, e.id));
      // 다시 그린 뒤 같은 자리(마지막이었으면 앞 줄)의 삭제 버튼으로, 비었으면 제목으로 포커스를 옮긴다
      const left = document.querySelectorAll("#log-list .row .btn-text");
      (left[Math.min(at, left.length - 1)] || $("log-title")).focus();
    });
    li.append(iconBox, text, del);
    return li;
  }

  function renderLog() {
    const select = $("boss-filter");
    const used = new Set(entries.map((e) => e.bossKey));
    const keys = [...(bosses || []).map((b) => b.key).filter((k) => used.has(k)),
      ...[...used].filter((k) => !bossByKey.has(k))];
    const current = keys.includes(select.value) ? select.value : "";
    select.replaceChildren(new Option("전체 보스", ""), ...keys.map((k) => new Option(bossName(k), k)));
    select.value = current;

    const cs = $("char-filter");
    const names = [...new Set(entries.map((e) => e.character).filter(Boolean))].sort();
    const curChar = names.includes(cs.value) ? cs.value : "";
    cs.replaceChildren(new Option("전체 캐릭터", ""), ...names.map((n) => new Option(n, n)));
    cs.value = curChar;

    const groups = DropLog.groupByDate(DropLog.filterEntries(entries, { bossKey: current, character: curChar }));
    $("log-list").replaceChildren(...groups.map((g) => {
      const day = el("div", "day");
      const list = el("ul", "rows");
      list.append(...g.entries.map(row));
      day.append(el("h3", null, dayLabel(g.date)), list);
      return day;
    }));
    $("log-empty").hidden = entries.length > 0;
    $("filter-wrap").hidden = entries.length === 0;
  }
  $("boss-filter").addEventListener("change", renderLog);
  $("char-filter").addEventListener("change", renderLog);

  function renderCounts() {
    const counts = DropLog.countByItem(entries);
    $("count-body").replaceChildren(...counts.map((c) => {
      const tr = el("tr");
      tr.append(el("td", null, c.itemName), el("td", "num", String(c.count)));
      return tr;
    }));
    $("count-table").hidden = counts.length === 0;
    $("count-empty").hidden = counts.length > 0;
  }

  function renderCharacters() {
    const names = [...new Set(entries.map((e) => e.character).filter(Boolean))].sort();
    $("characters").replaceChildren(...names.map((n) => new Option(n, n)));
  }

  // 캐릭터 그림. 이미지 주소는 넥슨 것만 쓰고, 못 받으면 그림 없이 이름만 남긴다.
  function charImg(c, cls) {
    const img = el("img", cls);
    img.src = c.image;
    img.alt = "";
    img.addEventListener("error", () => img.remove());
    return img;
  }

  // 기록하기의 캐릭터 칩: 일지에 쓰기를 켠 캐릭터만. 누르면 캐릭터 칸에 이름이 들어간다.
  function renderChips(useLast) {
    const picked = chars.filter((c) => c.picked);
    $("chips-field").hidden = picked.length === 0;
    const input = $("character");
    if (useLast && !input.value) { // 마지막으로 기록한 캐릭터를 기본으로
      const last = [...entries].reverse().find((e) => picked.some((c) => c.name === e.character));
      if (last) input.value = last.character;
    }
    $("chips").replaceChildren(...picked.map((c) => {
      const label = el("label", "chip");
      const r = radio("char-pick", c.name, input.value === c.name, () => { input.value = c.name; });
      label.append(r);
      if (c.image) label.append(charImg(c, "chip-img"));
      label.append(el("span", null, c.name), el("span", "chip-lv", `Lv.${c.level}`));
      return label;
    }));
  }
  $("character").addEventListener("input", () => {
    for (const r of document.querySelectorAll("#chips input")) r.checked = r.value === $("character").value;
  });

  // ── 캐릭터 탭(넥슨 오픈 API) ──
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function charStatus(text, isError) {
    const s = $("chars-status");
    s.className = isError ? "error" : "note";
    s.textContent = text;
  }

  function saveChars() {
    try { localStorage.setItem(CHARS_KEY, JSON.stringify(chars)); } catch (_) { charStatus("캐릭터 목록을 저장하지 못했습니다. 브라우저 저장 공간을 확인해 주세요.", true); }
  }

  // 넥슨 API 한 번 호출. 실패는 사용자에게 보일 문장을 가진 Error로 던진다(키는 문장에 넣지 않는다).
  async function nx(path) {
    const key = readStore(NEXON_KEY);
    if (!key) throw new Error("API 키를 먼저 저장해 주세요.");
    let res;
    try {
      res = await fetch(NEXON + path, { headers: { "x-nxopen-api-key": key }, signal: AbortSignal.timeout(15000) });
    } catch (e) {
      throw new Error(e.name === "TimeoutError" || e.name === "AbortError"
        ? "넥슨 서버가 15초 안에 답하지 않았습니다. 잠시 뒤 다시 시도해 주세요."
        : "넥슨 서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.");
    }
    let json = null;
    try { json = await res.json(); } catch (_) { /* 본문이 없거나 JSON이 아님 */ }
    if (!res.ok) throw new Error(DropLog.nexonErrorMessage(json && json.error && json.error.name));
    return json;
  }

  async function loadBasic(ocid) {
    const b = DropLog.parseCharacterBasic(ocid, await nx(`/maplestory/v1/character/basic?ocid=${encodeURIComponent(ocid)}`));
    if (!b) throw new Error("넥슨이 보낸 캐릭터 정보를 읽지 못했습니다.");
    return b;
  }
  const apply = (c, b) => Object.assign(c, { name: b.name, world: b.world, class: b.class, level: b.level, image: b.image, updatedAt: today() });

  // 호출하는 동안 버튼을 잠그고 상태 문구를 보인다.
  async function run(msg, fn) {
    if (busy) return;
    busy = true;
    charStatus(msg, false);
    renderChars();
    try { await fn(); } catch (e) { charStatus(e.message, true); } finally {
      busy = false;
      renderChars();
    }
  }

  function renderChars() {
    const hasKey = !!readStore(NEXON_KEY);
    $("key-off").hidden = hasKey;
    $("key-on").hidden = !hasKey;
    for (const id of ["chars-load", "add-btn"]) $(id).disabled = busy || !hasKey;
    for (const id of ["key-save", "key-clear"]) $(id).disabled = busy;
    $("chars-refresh").disabled = busy || !hasKey || !chars.some((c) => c.picked);
    $("add-name").disabled = busy;

    const n = chars.filter((c) => c.picked).length;
    const dates = chars.filter((c) => c.picked && c.updatedAt).map((c) => c.updatedAt).sort();
    $("chars-updated").textContent = chars.length ? `캐릭터 ${chars.length}개 중 ${n}개를 일지에 씁니다.` +
      (dates.length ? ` 마지막으로 받은 날짜: ${dates[dates.length - 1]}` : "") : "";
    $("chars-empty").hidden = chars.length > 0;
    $("chars-list").replaceChildren(...chars.map((c) => {
      const li = el("li", "row");
      const box = el("span", "row-icon");
      if (c.image) box.append(charImg(c));
      const text = el("div");
      text.append(el("p", "row-name", c.name), el("p", "row-meta", [c.world, c.class, `Lv.${c.level}`].filter(Boolean).join(" · ")));
      const label = el("label", "pick");
      const box2 = el("input");
      box2.type = "checkbox";
      box2.checked = c.picked;
      box2.disabled = busy;
      box2.setAttribute("aria-label", `${c.name} 일지에 쓰기`);
      box2.addEventListener("change", () => togglePick(c, box2.checked));
      label.append(box2, "일지에 쓰기");
      li.append(box, text, label);
      return li;
    }));
    renderChips(false);
  }

  function togglePick(c, on) {
    c.picked = on;
    saveChars();
    // 켤 때 그림이 없을 때만 1회 호출한다
    if (!on || c.image) return renderChars();
    run("그림을 불러오는 중…", async () => {
      apply(c, await loadBasic(c.ocid));
      saveChars();
      charStatus(`${c.name}의 그림을 받았습니다.`, false);
    });
  }

  $("key-save").addEventListener("click", () => {
    const key = $("key-input").value.trim();
    if (!/^[\x21-\x7e]{10,200}$/.test(key)) { charStatus("키 형식이 아닙니다. 넥슨 오픈 API 화면에 나온 키를 그대로 붙여 넣어 주세요.", true); return; }
    try { localStorage.setItem(NEXON_KEY, key); } catch (_) { charStatus("키를 저장하지 못했습니다.", true); return; }
    $("key-input").value = "";
    charStatus("키를 저장했습니다. \"내 캐릭터 불러오기\"를 눌러 주세요.", false);
    renderChars();
  });
  $("key-clear").addEventListener("click", () => {
    if (!confirm("저장된 API 키를 지울까요? 불러온 캐릭터 목록은 남습니다.")) return;
    try { localStorage.removeItem(NEXON_KEY); } catch (_) { /* 아래 화면이 그대로 보여 준다 */ }
    charStatus("키를 지웠습니다.", false);
    renderChars();
  });

  $("chars-load").addEventListener("click", () => run("불러오는 중…", async () => {
    const list = DropLog.parseCharacterList(await nx("/maplestory/v1/character/list"));
    chars = DropLog.mergeCharacters(chars, list);
    saveChars();
    charStatus(list.length ? `캐릭터 ${list.length}개를 불러왔습니다. 일지에 쓸 캐릭터를 켜 주세요.`
      : "불러온 캐릭터가 없습니다. 오른쪽의 \"이름으로 추가\"를 써 보세요.", false);
  }));

  $("chars-refresh").addEventListener("click", () => run("불러오는 중…", async () => {
    const list = chars.filter((c) => c.picked);
    for (const [i, c] of list.entries()) { // 개발 키는 초당 5회라 하나씩 차례로
      charStatus(`불러오는 중… (${i + 1}/${list.length})`, false);
      if (i) await sleep(250);
      try { apply(c, await loadBasic(c.ocid)); } finally { saveChars(); }
    }
    charStatus(`${list.length}개 캐릭터의 레벨과 그림을 새로 받았습니다.`, false);
  }));

  $("add-btn").addEventListener("click", () => {
    const name = $("add-name").value.trim();
    if (!name) { charStatus("캐릭터 이름을 적어 주세요.", true); return; }
    run("불러오는 중…", async () => {
      const id = await nx(`/maplestory/v1/id?character_name=${encodeURIComponent(name)}`);
      if (!id || typeof id.ocid !== "string" || !id.ocid) throw new Error("넥슨이 보낸 캐릭터 식별 값을 읽지 못했습니다.");
      await sleep(250);
      const b = await loadBasic(id.ocid);
      const old = chars.find((c) => c.ocid === b.ocid);
      const c = old || { ocid: b.ocid, picked: true };
      apply(c, b);
      c.picked = true;
      if (!old) chars.push(c);
      chars.sort((x, y) => y.level - x.level);
      saveChars();
      $("add-name").value = "";
      charStatus(`${c.name}을(를) 추가했습니다. 일지에 쓰는 것으로 켜져 있습니다.`, false);
    });
  });

  // ── 탭 ──
  const tabs = [["tab-log", "view-log"], ["tab-chars", "view-chars"]];
  function showTab(i) {
    tabs.forEach(([t, v], j) => {
      $(t).setAttribute("aria-selected", String(i === j));
      $(t).tabIndex = i === j ? 0 : -1;
      $(v).hidden = i !== j;
    });
  }
  tabs.forEach(([t], i) => {
    $(t).addEventListener("click", () => showTab(i));
    $(t).addEventListener("keydown", (ev) => {
      const d = ev.key === "ArrowRight" ? 1 : ev.key === "ArrowLeft" ? -1 : 0;
      if (!d) return;
      const j = (i + d + tabs.length) % tabs.length;
      showTab(j);
      $(tabs[j][0]).focus();
    });
  });

  // ── 백업 ──
  $("export").addEventListener("click", () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(entries, null, 2)], { type: "application/json" }));
    const a = el("a");
    a.href = url;
    a.download = `득템일지-${today()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  $("import").addEventListener("click", () => $("import-file").click());
  $("import-file").addEventListener("change", async (ev) => {
    const file = ev.target.files[0];
    ev.target.value = ""; // 같은 파일을 다시 골라도 change가 오게
    if (!file) return;
    try {
      const text = await file.text(); // 파일을 읽은 뒤에 저장소를 다시 읽는다
      refresh();
      const next = DropLog.mergeEntries(entries, DropLog.parseImport(text));
      const added = next.length - entries.length;
      const known = new Set(entries.map((x) => x.id));
      commit(next);
      queue((p) => addAll(p, next.filter((x) => !known.has(x.id))));
      $("backup-error").textContent = "";
      $("backup-msg").textContent = added ? `${added}건을 새로 가져왔습니다.` : "이미 있는 기록이라 새로 들어온 것이 없습니다.";
    } catch (e) {
      $("backup-msg").textContent = "";
      $("backup-error").textContent = e.message;
    }
  });

  // ── 구글 시트 ──
  // 시트로 보내는 add는 전부 여기서 만든다. 시트가 받을 수 없는 기록(normalizeEntry가 null)은 보내지 않는다.
  const addAll = (p, list) => list.reduce((q, x) => {
    const n = DropLog.normalizeEntry(x);
    return n ? DropLog.pendingAfterAdd(q, { ...n, bossName: bossName(n.bossKey) }) : q;
  }, p);

  // 시트가 연결돼 있을 때만 보낼 변경을 쌓고 보낸다. 연결 전에는 아무 일도 하지 않는다.
  function queue(change) {
    if (!sheetUrl) return;
    pending = change(pending);
    savePending();
    renderSheet();
    sync();
  }

  function setStatus(text, isError) {
    const s = $("sheet-status");
    s.className = isError ? "error" : "note";
    s.textContent = text;
  }

  function renderSheet() {
    $("sheet-off").hidden = !!sheetUrl;
    $("sheet-on").hidden = !sheetUrl;
    if (!sheetUrl) return;
    const parts = ["연결됨"];
    if (lastSync) parts.push(`마지막 동기화 ${lastSync}`);
    if (pending.length) parts.push(`보내지 못한 변경 ${pending.length}건`);
    $("sheet-state").textContent = parts.join(" · ");
  }

  const sameOp = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  const MAX_OPS = 500; // sheet-script.js의 한 요청 한도와 같다
  const BEFORE_KEY = "maple-drop-log.v1.before-sync";
  const NET_FAIL = "시트에 보내지 못했습니다. 인터넷 연결을 확인해 주세요. 변경은 이 브라우저에 남아 있고 다음에 다시 보냅니다. 처음 연결이라면 배포할 때 액세스 권한을 \"모든 사용자\"로 했는지도 확인해 주세요.";

  // 요청 한 번. 실패는 사용자에게 보일 문장을 가진 Error로 던진다.
  async function post(url, ops) {
    let res;
    try {
      res = await fetch(url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ ops }), redirect: "follow", signal: AbortSignal.timeout(30000) });
    } catch (e) {
      if (e instanceof TypeError || e.name === "TimeoutError" || e.name === "AbortError") throw new Error(NET_FAIL);
      throw e;
    }
    let json;
    try { json = await res.json(); } catch (e) {
      if (e && (e.name === "TimeoutError" || e.name === "AbortError")) throw new Error(NET_FAIL);
      throw new Error("시트 응답을 읽지 못했습니다. 배포 설정(액세스 권한: 모든 사용자)을 확인해 주세요.");
    }
    if (!json || json.ok !== true || !Array.isArray(json.entries) ||
        !json.entries.every((x) => x && ["id", "date", "bossKey", "itemName"].every((k) => typeof x[k] === "string"))) {
      throw new Error(json && json.ok === false && json.error ? json.error : "시트 응답이 올바르지 않습니다.");
    }
    return json.entries;
  }

  const SENDING = "시트에 보내는 중…";
  const BACKUP_FAIL = "브라우저 저장 공간이 부족해 시트 내용을 반영하지 못했습니다. 내보내기로 백업해 주세요.";

  // 줄어드는 동기화 직전의 목록을 최대 5개까지, 새 것부터 보관한다. 쓰지 못하면 false.
  function saveBackup(list) {
    let old = [];
    try {
      const v = JSON.parse(localStorage.getItem(BEFORE_KEY) || "[]");
      if (Array.isArray(v)) old = v.filter((b) => b && typeof b.at === "string" && Array.isArray(b.entries));
    } catch (_) { /* 깨졌으면 새로 시작 */ }
    try {
      localStorage.setItem(BEFORE_KEY, JSON.stringify([{ at: new Date().toISOString(), entries: list }, ...old].slice(0, 5)));
      return true;
    } catch (_) { return false; }
  }

  async function sync() {
    if (!sheetUrl) return;
    if (syncing) { dirty = true; return; }
    syncing = true;
    lastTry = Date.now();
    const url = sheetUrl;
    let reuploaded = false, backedUp = false, stale = false, kept = 0;
    try {
      // 변경이 500건을 넘으면 나눠서 보낸다. 처음 한 번은 변경이 없어도 읽어 온다.
      for (let first = true; first || pending.length; first = false) {
        refresh();
        if (url !== sheetUrl) { stale = true; return; } // 그사이 연결을 끊었거나 바꿨다
        setStatus(SENDING, false);
        const sent = pending.slice(0, MAX_OPS);
        const fromSheet = await post(url, sent);
        refresh();
        if (url !== sheetUrl) { stale = true; return; } // 늦게 온 응답은 버린다
        // 시트가 받은 변경은 저장 성공 여부와 상관없이 메모리 대기열에서 뺀다(같은 묶음을 되풀이해 보내지 않게)
        for (const op of sent) {
          const i = pending.findIndex((p) => sameOp(p, op));
          if (i >= 0) pending.splice(i, 1);
        }
        const pendingSaved = savePending();
        const sendable = entries.some((x) => DropLog.normalizeEntry(x));
        if (fromSheet.length === 0 && sendable && !sent.some((op) => op.type === "remove")) {
          // 시트가 비어 왔다(탭을 지웠을 수 있다). 화면을 비우지 않고 이 브라우저의 기록을 다시 올린다.
          if (reuploaded) throw new Error("시트가 계속 비어 있습니다. 스크립트 배포 상태를 확인해 주세요. 이 브라우저의 기록은 그대로 있습니다.");
          reuploaded = true;
          const queued = new Set(pending.filter((op) => op.type === "add").map((op) => op.entry.id));
          pending = addAll(pending, entries.filter((x) => !queued.has(x.id)));
          if (!savePending()) break;
          continue;
        }
        const m = DropLog.mergeSheetAnswer(entries, fromSheet, sent, pending);
        if (m.dropped > 0 && !backedUp) {
          if (!saveBackup(entries)) throw new Error(BACKUP_FAIL);
          backedUp = true;
        }
        kept = m.keptLocalOnly;
        lastSync = new Date().toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });
        commit(m.entries);
        if (!pendingSaved) { setStatus("", false); return; } // 저장 실패 안내(위쪽 배너)만 남기고 이번 동기화는 멈춘다
      }
      setStatus(kept > 0 ? `시트에 올리지 못한 기록 ${kept}건은 이 브라우저에만 있습니다.`
        : reuploaded ? "시트가 비어 있어 이 브라우저의 기록을 다시 올렸습니다." : "시트와 같은 내용입니다.", false);
    } catch (e) {
      if (url === sheetUrl) setStatus(e.message, true);
      else stale = true;
    } finally {
      syncing = false;
      if (stale && $("sheet-status").textContent === SENDING) setStatus("", false);
      renderSheet();
      if (dirty) { dirty = false; sync(); }
    }
  }

  $("sheet-connect").addEventListener("click", () => {
    const url = $("sheet-url").value.trim();
    if (!DropLog.isSheetUrl(url)) {
      setStatus("웹 앱 주소가 아닙니다. https://script.google.com/macros/s/…/exec 형태여야 합니다.", true);
      return;
    }
    refresh();
    try { localStorage.setItem(URL_KEY, url); } catch (_) { setStatus("주소를 저장하지 못했습니다.", true); return; }
    sheetUrl = url;
    $("sheet-url").value = "";
    pending = addAll([], entries); // 지금 일지를 올린다
    savePending();
    renderSheet();
    sync();
  });
  $("sheet-sync").addEventListener("click", sync);
  $("sheet-disconnect").addEventListener("click", () => {
    if (!confirm("시트 연결을 끊을까요? 이 브라우저의 기록은 그대로 남고, 시트에는 더 보내지 않습니다.")) return;
    try { localStorage.removeItem(URL_KEY); localStorage.removeItem(PENDING_KEY); } catch (_) { /* 메모리에서도 끊는다 */ }
    sheetUrl = "";
    pending = [];
    setStatus("연결을 끊었습니다.", false);
    renderSheet();
  });
  window.addEventListener("focus", () => { if (sheetUrl && Date.now() - lastTry > 60000) sync(); });

  // 탭을 밤새 열어 두면 어제 날짜로 기록되므로, 돌아왔을 때 우리가 넣은 날짜 그대로면 오늘로 갱신한다.
  // 사용자가 직접 고른 날짜는 건드리지 않는다. (저장 후에도 날짜 칸은 그대로 두므로 같은 규칙이 적용된다)
  function syncDate() {
    const t = today();
    if ($("date").value === defaultDate && t !== defaultDate) $("date").value = defaultDate = t;
  }
  window.addEventListener("focus", syncDate);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) syncDate(); });
  $("date").value = defaultDate = today();
  renderBosses();
  renderLog();
  renderCounts();
  renderCharacters();
  renderChars();
  renderChips(true);
  renderSheet();
  sync();
})();
