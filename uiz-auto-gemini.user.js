// ==UserScript==
// @name         Quiz Auto (Lazy) — Strict Memory + Harvest + FIB + MAQ + Auto-Retake 10/10
// @namespace    vanh-quiz-auto
// @version      4.2
// @description  Tự động làm MCQ, MAQ (checkbox), FIB. Tự học từ trang review và tự làm lại đến khi đạt 10/10.
// @match        *://*/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
    /* ===== Consts & Storage ===== */
    const LS_NQ          = "quiz_auto_num_questions";
    const LS_DELAY       = "quiz_auto_delay_secs";
    const LS_RETAKE      = "quiz_auto_retake_until_full";
    const LS_AUTOHARVEST = "quiz_auto_harvest_on_review";
    const SS_STATE       = "quiz_auto_state_v2";
    const SS_LAST_STATUS = "quiz_auto_last_status_v1";
    const LS_MEM         = "quiz_auto_memory_v1";
    const LS_MAQMEM      = "quiz_auto_maq_memory_v1";
    const LS_FIBMEM      = "quiz_auto_fib_memory_v1";

    const SELECTORS = {
        QUESTION_VISIBLE: "[id^='question_'][id$='_question_text'].question_text",
        QUESTION_HIDDEN:  ".original_question_text textarea[name='question_text']",
        ANSWER_BLOCKS:    ".answers .answer",
        ANSWER_LABEL:     ".answer_label, .answer_text",
        ANSWER_RADIO:     "input[type='radio'].question_input",
        ANSWER_CHECKBOX:  "input[type='checkbox'].question_input",
        NEXT_BUTTON:      "button.next-question",
        SUBMIT_BUTTON:    "#submit_quiz_button, .btn.submit_button.quiz_submit",
        TAKE_AGAIN_BTN:   "#take_quiz_link, a.btn-primary[href*='/take']",
        FIB_QUESTION:     ".fill_in_multiple_blanks_question",
        FIB_INPUT:        "input.question_input[name]"
    };

    /* ===== Utils ===== */
    const normWS = s => (s || "").replace(/\s+/g, " ").trim();
    const sleep  = ms => new Promise(r => setTimeout(r, ms));
    function strHash(s) { let h = 2166136261 >>> 0; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 16777619) >>> 0; } return String(h); }
    function stripDiacritics(str) { return (str || "").normalize("NFD").replace(/[\u0300-\u036f]/g, ""); }
    function normalizeText(s) {
        const a = normWS(s).toLowerCase().replace(/[""\"':,.!?()[\]{}•*<>/\\|;~^`+=_-]+/g, " ").replace(/\s+/g, " ").trim();
        return { raw: s || "", n: a, na: stripDiacritics(a) };
    }
    function sameText(a, b) { return !!(a && b) && (a.n === b.n || a.na === b.na); }
    function qKeyOf(s) { const t = normalizeText(s); return (t.na || t.n).slice(0, 400); }
    function comboKeyOf(normArr) {
        return (normArr || []).map(t => (t.na || t.n)).filter(Boolean).sort().join("||");
    }
    function pushUnique(arr, t) {
        if (!t || !t.n) return false;
        if (!arr.some(x => x.n === t.n || x.na === t.na)) { arr.push(t); return true; }
        return false;
    }

    /* ===== MCQ Memory ===== */
    function loadMem()  { try { return JSON.parse(localStorage.getItem(LS_MEM) || "{}"); } catch { return {}; } }
    function saveMem(m) { localStorage.setItem(LS_MEM, JSON.stringify(m || {})); updateMemStats(); }
    function ensureEntry(mem, qKey) {
        if (!mem[qKey]) mem[qKey] = { wrong: [], options: [] };
        if (!Array.isArray(mem[qKey].wrong))   mem[qKey].wrong = [];
        if (!Array.isArray(mem[qKey].options)) mem[qKey].options = [];
        return mem[qKey];
    }
    function setCorrectText(qKey, raw) {
        const mem = loadMem(); const e = ensureEntry(mem, qKey);
        e.correct = normalizeText(raw); pushUnique(e.options, e.correct); saveMem(mem);
    }
    function addWrongText(qKey, raw) {
        const mem = loadMem(); const e = ensureEntry(mem, qKey);
        const t = normalizeText(raw); pushUnique(e.wrong, t); pushUnique(e.options, t); saveMem(mem);
    }
    function setQuestionRaw(qKey, qRaw) {
        const mem = loadMem(); const e = ensureEntry(mem, qKey);
        if (qRaw && (!e.qRaw || e.qRaw.length < qRaw.length)) e.qRaw = qRaw;
        saveMem(mem);
    }
    function mergeOptionsText(qKey, answersArray) {
        if (!Array.isArray(answersArray)) return;
        const mem = loadMem(); const e = ensureEntry(mem, qKey);
        for (const raw of answersArray) pushUnique(e.options, normalizeText(raw));
        saveMem(mem);
    }
    function migrateEntryWithOptions(entry, optionsMeta) {
        if (!entry) return;
        if (!Array.isArray(entry.options)) entry.options = [];
        if (entry.correct && entry.correct.n) pushUnique(entry.options, entry.correct);
        if (Number.isInteger(entry.correctIndex) && optionsMeta[entry.correctIndex] && !(entry.correct && entry.correct.n)) {
            entry.correct = normalizeText(optionsMeta[entry.correctIndex].raw);
            pushUnique(entry.options, entry.correct);
        }
        if (entry.wrong && entry.wrong.length && typeof entry.wrong[0] === "number") {
            const newWrong = [];
            for (const wi of entry.wrong) {
                if (Number.isInteger(wi) && optionsMeta[wi]) {
                    const t = normalizeText(optionsMeta[wi].raw);
                    pushUnique(newWrong, t); pushUnique(entry.options, t);
                }
            }
            entry.wrong = newWrong;
        }
    }

    /* ===== MAQ (Multi-Answer Checkbox) Memory ===== */
    function loadMAQMem()  { try { return JSON.parse(localStorage.getItem(LS_MAQMEM) || "{}"); } catch { return {}; } }
    function saveMAQMem(m) { localStorage.setItem(LS_MAQMEM, JSON.stringify(m || {})); updateMemStats(); }
    function ensureMAQEntry(mem, qKey) {
        if (!mem[qKey]) mem[qKey] = { options: [], correctSet: null, correctItems: [], wrongItems: [], wrongCombos: [] };
        const e = mem[qKey];
        if (!Array.isArray(e.options))      e.options = [];
        if (!Array.isArray(e.correctItems)) e.correctItems = [];
        if (!Array.isArray(e.wrongItems))   e.wrongItems = [];
        if (!Array.isArray(e.wrongCombos))  e.wrongCombos = [];
        if (e.correctSet !== null && !Array.isArray(e.correctSet)) e.correctSet = null;
        return e;
    }
    function setMAQQuestionRaw(qKey, qRaw) {
        const mem = loadMAQMem(); const e = ensureMAQEntry(mem, qKey);
        if (qRaw && (!e.qRaw || e.qRaw.length < qRaw.length)) e.qRaw = qRaw;
        saveMAQMem(mem);
    }
    function mergeMAQOptionsText(qKey, answersArray) {
        if (!Array.isArray(answersArray)) return;
        const mem = loadMAQMem(); const e = ensureMAQEntry(mem, qKey);
        for (const raw of answersArray) pushUnique(e.options, normalizeText(raw));
        saveMAQMem(mem);
    }
    function setMAQCorrectSet(qKey, rawArray) {
        if (!Array.isArray(rawArray) || !rawArray.length) return false;
        const mem = loadMAQMem(); const e = ensureMAQEntry(mem, qKey);
        const oldKey = e.correctSet ? comboKeyOf(e.correctSet) : "";
        const nextSet = [];
        for (const raw of rawArray) {
            const t = normalizeText(raw);
            pushUnique(nextSet, t);
            pushUnique(e.options, t);
            pushUnique(e.correctItems, t);
        }
        if (!nextSet.length) return false;
        e.correctSet = nextSet;
        saveMAQMem(mem);
        return comboKeyOf(nextSet) !== oldKey;
    }
    function addMAQCorrectItem(qKey, raw) {
        const mem = loadMAQMem(); const e = ensureMAQEntry(mem, qKey);
        const t = normalizeText(raw);
        const added = pushUnique(e.correctItems, t);
        pushUnique(e.options, t);
        e.wrongItems = e.wrongItems.filter(w => !sameText(w, t));
        saveMAQMem(mem);
        return added;
    }
    function addMAQWrongItem(qKey, raw) {
        const mem = loadMAQMem(); const e = ensureMAQEntry(mem, qKey);
        const t = normalizeText(raw);
        if (e.correctItems.some(c => sameText(c, t))) return false;
        const added = pushUnique(e.wrongItems, t);
        pushUnique(e.options, t);
        saveMAQMem(mem);
        return added;
    }
    function addMAQWrongCombo(qKey, rawArray) {
        if (!Array.isArray(rawArray) || !rawArray.length) return false;
        const mem = loadMAQMem(); const e = ensureMAQEntry(mem, qKey);
        const normArr = rawArray.map(normalizeText).filter(t => t.n);
        const cKey = comboKeyOf(normArr);
        if (!cKey || e.wrongCombos.includes(cKey)) return false;
        e.wrongCombos.push(cKey);
        saveMAQMem(mem);
        return true;
    }
    function maqStats() {
        const mem = loadMAQMem();
        let total = 0, correctQ = 0, wrongCombos = 0;
        for (const k in mem) {
            total++;
            if (Array.isArray(mem[k]?.correctSet) && mem[k].correctSet.length) correctQ++;
            if (Array.isArray(mem[k]?.wrongCombos)) wrongCombos += mem[k].wrongCombos.length;
        }
        return { total, correctQ, wrongCombos };
    }

    /* ===== Fill-in-Blanks (FIB) Memory ===== */
    function loadFIBMem()  { try { return JSON.parse(localStorage.getItem(LS_FIBMEM) || "{}"); } catch { return {}; } }
    function saveFIBMem(m) { localStorage.setItem(LS_FIBMEM, JSON.stringify(m || {})); updateMemStats(); }
    function setFIBCorrect(qKey, blankName, correctValue) {
        if (!qKey || !blankName || correctValue === undefined || correctValue === null) return;
        const mem = loadFIBMem();
        if (!mem[qKey]) mem[qKey] = {};
        mem[qKey][blankName] = { correct: correctValue };
        saveFIBMem(mem);
    }
    function getFIBEntry(qKey) { return loadFIBMem()[qKey] || null; }
    function fibStats() {
        const mem = loadFIBMem();
        let qCount = 0, blankCount = 0;
        for (const k in mem) {
            if (!mem[k]) continue;
            const blanks = Object.keys(mem[k]);
            if (blanks.length) { qCount++; blankCount += blanks.length; }
        }
        return { qCount, blankCount };
    }

    /* ===== Persistent State ===== */
    function loadState() { try { return JSON.parse(sessionStorage.getItem(SS_STATE) || "{}"); } catch { return {}; } }
    function saveState(st) { sessionStorage.setItem(SS_STATE, JSON.stringify(st || {})); }
    function clearState() { sessionStorage.removeItem(SS_STATE); }
    function isRunning() { return !!loadState().running; }

    /* ===== Attempt History & Retake Helpers ===== */
    function findAttemptHistoryTable(rootDoc = document) {
        const bySummary = rootDoc.querySelector(
            "table.ic-Table[summary*='attempt history' i], table.ic-Table[summary*='quiz attempt' i]"
        );
        if (bySummary) return bySummary;
        const tables = rootDoc.querySelectorAll("table.ic-Table, table.ic-Table--condensed");
        for (const t of tables) {
            const headText = normWS(t.querySelector("thead")?.textContent || "").toLowerCase();
            if (headText.includes("attempt") && headText.includes("score")) return t;
        }
        return null;
    }

    function parseScoreText(text) {
        const cleaned = normWS(text);
        if (!cleaned) return null;
        const m = cleaned.match(/(\d+(?:[.,]\d+)?)\s*(?:out\s+of|\/)\s*(\d+(?:[.,]\d+)?)/i);
        if (!m) return null;
        const score = parseFloat(m[1].replace(",", "."));
        const max   = parseFloat(m[2].replace(",", "."));
        if (!Number.isFinite(score) || !Number.isFinite(max) || max <= 0) return null;
        return {
            score,
            max,
            raw: `${m[1]}/${m[2]}`,
            isFull: score >= max - 1e-6
        };
    }

    function parseAttemptHistory(table) {
        if (!table) return null;
        const headers = [...table.querySelectorAll("thead tr > *")].map(el => normWS(el.textContent).toLowerCase());
        const attemptCol = headers.findIndex(h => h.includes("attempt"));
        const scoreCol   = headers.findIndex(h => h.includes("score"));

        const rows = [];
        for (const tr of table.querySelectorAll("tbody tr")) {
            const cells = [...tr.children];
            if (!cells.length) continue;

            const badge = normWS(cells[0]?.textContent || "");
            const attemptCell = cells[attemptCol >= 0 ? attemptCol : 1] || cells[0];
            const scoreCell   = cells[scoreCol   >= 0 ? scoreCol   : cells.length - 1] || cells[cells.length - 1];

            const attemptLabel = normWS(attemptCell?.textContent || "");
            const scoreInfo    = parseScoreText(scoreCell?.textContent || "");
            const href         = attemptCell?.querySelector("a[href]")?.getAttribute("href") || null;
            let historyUrl     = null;
            if (href) {
                try { historyUrl = new URL(href, window.location.href).href; } catch { historyUrl = null; }
            }

            rows.push({
                badge,
                attemptLabel,
                scoreInfo,
                historyUrl,
                isKept: tr.classList.contains("kept") || /kept/i.test(badge),
                isLatest: /latest/i.test(badge)
            });
        }

        const hasFull = rows.some(r => r.scoreInfo && r.scoreInfo.isFull);
        const fullRow = rows.find(r => r.scoreInfo && r.scoreInfo.isFull) || null;
        const latest  = rows.find(r => r.isLatest) || rows.find(r => r.scoreInfo) || rows[0] || null;
        const sig     = rows.map(r => `${r.attemptLabel}:${r.scoreInfo?.raw || ""}`).join("|");

        return { rows, hasFull, fullRow, latest, sig };
    }

    function findTakeAgainButton() {
        const direct = document.getElementById("take_quiz_link");
        if (direct) return direct;
        return document.querySelector(SELECTORS.TAKE_AGAIN_BTN);
    }

    function isQuizSummaryPage() {
        return !!(findAttemptHistoryTable() || findTakeAgainButton());
    }

    /* ===== DOM helpers ===== */
    function getQuestionText() {
        const el = document.querySelector(SELECTORS.QUESTION_VISIBLE);
        if (el && normWS(el.innerText || el.textContent)) return normWS(el.innerText || el.textContent);
        const hidden = document.querySelector(SELECTORS.QUESTION_HIDDEN);
        if (hidden && normWS(hidden.value)) return normWS(hidden.value);
        throw new Error("Không tìm thấy text câu hỏi");
    }

    function detectQuestionType(block) {
        const hasRadio    = !!block.querySelector(SELECTORS.ANSWER_RADIO);
        const hasCheckbox = !!block.querySelector(SELECTORS.ANSWER_CHECKBOX);
        if (block.classList.contains("fill_in_multiple_blanks_question") ||
            (!!block.querySelector("input.question_input[type='text'][name]") && !hasRadio && !hasCheckbox)) {
            return "fib";
        }
        if (block.classList.contains("multiple_answers_question") || hasCheckbox) {
            return "maq";
        }
        return "mcq";
    }

    function getQuizQuestionBlocks() {
        const set = new Set();
        const out = [];
        const selectors = [
            ".display_question.question",
            ".question_holder",
            ".question",
            ".display_question"
        ];
        for (const s of selectors) {
            document.querySelectorAll(s).forEach(el => {
                const hasText = !!el.querySelector(".question_text, .original_question_text textarea[name='question_text']");
                if (hasText && !set.has(el)) { set.add(el); out.push(el); }
            });
        }
        return out.filter(el => !out.some(other => other !== el && other.contains(el)));
    }

    function enableAndCheck(radio) {
        radio.removeAttribute("disabled"); radio.disabled = false; radio.checked = true;
        radio.dispatchEvent(new Event("change", { bubbles: true }));
        radio.dispatchEvent(new Event("input",  { bubbles: true }));
    }
    function setCheckboxState(checkbox, shouldCheck) {
        if (!checkbox) return;
        checkbox.removeAttribute("disabled");
        checkbox.disabled = false;
        const target = Boolean(shouldCheck);
        if (Boolean(checkbox.checked) !== target) {
            checkbox.checked = target;
            checkbox.dispatchEvent(new Event("input",  { bubbles: true }));
            checkbox.dispatchEvent(new Event("change", { bubbles: true }));
        }
    }
    function fillInput(inputEl, value) {
        const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
        if (nativeInputValueSetter) nativeInputValueSetter.call(inputEl, value);
        else inputEl.value = value;
        inputEl.dispatchEvent(new Event("input",  { bubbles: true }));
        inputEl.dispatchEvent(new Event("change", { bubbles: true }));
    }
    function clickNext() {
        const btn = document.querySelector(SELECTORS.NEXT_BUTTON);
        if (btn) btn.click();
    }
    function clickSubmit() {
        const btn = document.querySelector(SELECTORS.SUBMIT_BUTTON);
        if (btn) { btn.click(); setStatus("Submitted! Đang chờ bảng điểm..."); return true; }
        setStatus("Không tìm thấy nút Submit");
        return false;
    }

    /* ===== MAQ Combo Picker ===== */
    function pickMAQCombo(opts, ent) {
        if (ent && Array.isArray(ent.correctSet) && ent.correctSet.length) {
            const matched = opts.filter(o => ent.correctSet.some(c => sameText(o.t, c)));
            if (matched.length === ent.correctSet.length) return matched.map(o => o.idx);
        }

        const wrongCombos = new Set(Array.isArray(ent?.wrongCombos) ? ent.wrongCombos : []);
        const must = [];
        const uncertain = [];

        for (const o of opts) {
            if (ent?.correctItems?.some(c => sameText(o.t, c))) must.push(o);
            else if (ent?.wrongItems?.some(w => sameText(o.t, w))) { /* skip */ }
            else uncertain.push(o);
        }

        if (!uncertain.length) {
            return must.length ? must.map(o => o.idx) : [opts[Math.floor(Math.random() * opts.length)].idx];
        }

        if (uncertain.length <= 8) {
            const validCombos = [];
            const fallbackCombos = [];
            const totalMasks = 1 << uncertain.length;
            const startMask = must.length ? 0 : 1;

            for (let mask = startMask; mask < totalMasks; mask++) {
                const combo = must.slice();
                for (let b = 0; b < uncertain.length; b++) {
                    if (mask & (1 << b)) combo.push(uncertain[b]);
                }
                fallbackCombos.push(combo);
                if (!wrongCombos.has(comboKeyOf(combo.map(o => o.t)))) validCombos.push(combo);
            }
            const pool = validCombos.length ? validCombos : fallbackCombos;
            return pool[Math.floor(Math.random() * pool.length)].map(o => o.idx);
        }

        for (let attempt = 0; attempt < 50; attempt++) {
            const combo = must.slice();
            for (const o of uncertain) if (Math.random() < 0.5) combo.push(o);
            if (!combo.length) combo.push(uncertain[Math.floor(Math.random() * uncertain.length)]);
            if (!wrongCombos.has(comboKeyOf(combo.map(o => o.t)))) return combo.map(o => o.idx);
        }

        const fallback = must.slice();
        if (!fallback.length) fallback.push(uncertain[Math.floor(Math.random() * uncertain.length)]);
        return fallback.map(o => o.idx);
    }

    function processQuestionBlock(block) {
        let qText = "";
        const q1 = block.querySelector("[id^='question_'][id$='_question_text'].question_text");
        const q2 = block.querySelector(".original_question_text textarea[name='question_text']");
        if (q1 && normWS(q1.innerText || q1.textContent)) qText = normWS(q1.innerText || q1.textContent);
        else if (q2 && normWS(q2.value)) qText = normWS(q2.value);
        else {
            const h = block.querySelector(".question_text, .text, h3, h4");
            if (h) qText = normWS(h.innerText || h.textContent || "");
        }
        if (!qText) return null;

        const key = qKeyOf(qText);
        const qType = detectQuestionType(block);

        if (qType === "fib") {
            const inputs = [...block.querySelectorAll("input.question_input[type='text'][name]")]
                .map(el => ({ name: el.getAttribute("name"), el }))
                .filter(x => x.name);
            if (!inputs.length) return { qText, type: qType };
            const entry = getFIBEntry(key);
            for (const { name, el } of inputs) {
                const val = entry?.[name]?.correct ?? null;
                if (val !== null && val !== "") fillInput(el, val);
            }
            return { qText, type: qType };
        }

        if (qType === "maq") {
            const answerBlocks = [...block.querySelectorAll(".answers .answer, .answer")];
            const items = answerBlocks.map(b => {
                const label = b.querySelector(SELECTORS.ANSWER_LABEL);
                const raw = label ? (label.innerText || label.textContent || "") : "";
                return {
                    raw: normWS(raw),
                    t: normalizeText(raw),
                    checkbox: b.querySelector(SELECTORS.ANSWER_CHECKBOX),
                    el: b
                };
            }).filter(x => x.raw && x.checkbox).map((x, idx) => ({ ...x, idx }));

            if (!items.length) return { qText, type: qType };

            const opts = items.map(it => ({ idx: it.idx, raw: it.raw, t: it.t }));
            setMAQQuestionRaw(key, qText);
            mergeMAQOptionsText(key, opts.map(o => o.raw));

            const ent = loadMAQMem()[key];
            const pickedIndices = new Set(pickMAQCombo(opts, ent));
            for (const it of items) setCheckboxState(it.checkbox, pickedIndices.has(it.idx));
            return { qText, type: qType };
        }

        // MCQ
        const answerBlocks = [...block.querySelectorAll(".answers .answer, .answer")];
        const items = answerBlocks.map(b => {
            const label = b.querySelector(SELECTORS.ANSWER_LABEL);
            const raw = label ? (label.innerText || label.textContent || "") : "";
            return {
                raw: normWS(raw),
                t: normalizeText(raw),
                radio: b.querySelector(SELECTORS.ANSWER_RADIO),
                el: b
            };
        }).filter(x => x.raw && x.radio).map((x, idx) => ({ ...x, idx }));

        if (!items.length) return { qText, type: qType };

        const mem = loadMem();
        const entry = mem[key];
        const opts = items.map(it => ({ idx: it.idx, raw: it.raw, t: it.t }));

        setQuestionRaw(key, qText);
        mergeOptionsText(key, opts.map(o => o.raw));
        if (entry) migrateEntryWithOptions(entry, opts);

        const freshMem = loadMem();
        const ent = freshMem[key];

        if (ent && ent.correct && ent.correct.n) {
            const pick = opts.find(o => sameText(o.t, ent.correct));
            if (pick) { enableAndCheck(items[pick.idx].radio); return { qText, type: qType }; }
        }

        let allowed = opts.slice();
        if (ent && Array.isArray(ent.wrong) && ent.wrong.length) {
            allowed = allowed.filter(o => !ent.wrong.some(w => sameText(o.t, w)));
            if (!allowed.length) allowed = opts.slice();
        }
        if (allowed.length === 1) { enableAndCheck(items[allowed[0].idx].radio); return { qText, type: qType }; }

        if (allowed.length > 0) {
            const pick = allowed[Math.floor(Math.random() * allowed.length)];
            enableAndCheck(items[pick.idx].radio);
            return { qText, type: qType };
        }
        return { qText, type: qType };
    }

    async function runOnce() {
        const blocks = getQuizQuestionBlocks();
        if (!blocks.length) throw new Error("Không tìm thấy block câu hỏi nào");

        let firstQText = "";
        let fibCount = 0, maqCount = 0, mcqCount = 0;

        for (const block of blocks) {
            const res = processQuestionBlock(block);
            if (res && res.qText) {
                if (!firstQText) firstQText = res.qText;
                if (res.type === "fib") fibCount++;
                else if (res.type === "maq") maqCount++;
                else mcqCount++;
            }
        }

        setStatus(`Đã làm: ${blocks.length} câu (${mcqCount} MCQ, ${maqCount} MAQ, ${fibCount} FIB)`);
        return firstQText || "multi-questions-page";
    }

    /* ===== Review-page: Harvest ===== */
    function getAllQuestionBlocksOnReviewPage(rootDoc = document) {
        const sels = [
            ".display_question.question.multiple_choice_question",
            ".display_question.multiple_choice_question",
            ".question.multiple_choice_question",
            ".display_question.question.multiple_answers_question",
            ".display_question.multiple_answers_question",
            ".question.multiple_answers_question",
            ".display_question.question.fill_in_multiple_blanks_question",
            ".display_question.fill_in_multiple_blanks_question",
            ".quiz_sortable .display_question.question",
        ];
        const set = new Set(); const out = [];
        for (const s of sels) rootDoc.querySelectorAll(s).forEach(n => { if (!set.has(n)) { set.add(n); out.push(n); } });
        return out;
    }

    function findChosenIndex(block, answerBlocks) {
        const sel = block.querySelector(".answer.selected_answer") || block.querySelector(".selected_answer");
        if (sel) { const idx = answerBlocks.indexOf(sel.closest(".answer") || sel); if (idx >= 0) return idx; }
        for (let i = 0; i < answerBlocks.length; i++) {
            const r = answerBlocks[i].querySelector("input[type='radio'].question_input");
            if (r && (r.checked || r.hasAttribute("checked"))) return i;
        }
        for (let i = 0; i < answerBlocks.length; i++) {
            if (/You selected this answer/i.test(answerBlocks[i].getAttribute("title") || "")) return i;
        }
        for (let i = 0; i < answerBlocks.length; i++) {
            const r = answerBlocks[i].querySelector("input[type='radio']");
            if (r && r.getAttribute("aria-checked") === "true") return i;
        }
        return -1;
    }

    function parseQuestionBlockMAQ(block, qText, isIncorrect) {
        const qKey = qKeyOf(qText);
        const answerBlocks = Array.from(block.querySelectorAll(".answers .answer"));
        if (!answerBlocks.length) return { error: "no_answers", qText };

        const isPartial = block.classList.contains("partial_credit");
        const fullyIncorrect = isIncorrect || isPartial;

        const answers = [];
        const chosenIndices = [];
        const chosenTexts = [];
        const markedCorrectTexts = [];
        const markedWrongTexts = [];

        for (let i = 0; i < answerBlocks.length; i++) {
            const b = answerBlocks[i];
            const labelEl = b.querySelector(SELECTORS.ANSWER_LABEL);
            const raw = normWS(labelEl ? (labelEl.innerText || labelEl.textContent || "") : "");
            answers.push(raw);

            const cb = b.querySelector(SELECTORS.ANSWER_CHECKBOX) || b.querySelector("input[type='checkbox']");
            const isSelected =
                b.classList.contains("selected_answer") ||
                !!(cb && (cb.checked || cb.hasAttribute("checked") || cb.getAttribute("aria-checked") === "true")) ||
                /You selected this answer/i.test(b.getAttribute("title") || "");

            if (isSelected) {
                chosenIndices.push(i);
                if (raw) chosenTexts.push(raw);
            }

            const hasCorrectMark = b.classList.contains("correct_answer") || !!b.querySelector(".answer_arrow.correct");
            const hasWrongMark   = b.classList.contains("wrong_answer")   || !!b.querySelector(".answer_arrow.incorrect");

            if (raw && hasCorrectMark) markedCorrectTexts.push(raw);
            else if (raw && hasWrongMark && isSelected) markedWrongTexts.push(raw);
        }

        if (!chosenIndices.length && !markedCorrectTexts.length) return { error: "no_chosen", qText };

        return {
            type: "maq", qText, qKey, isIncorrect: fullyIncorrect,
            answers, chosenIndices, chosenTexts, markedCorrectTexts, markedWrongTexts
        };
    }

    function parseQuestionBlockFIB(block, qText, isIncorrect) {
        const qKey = qKeyOf(qText);
        const inputs = [...block.querySelectorAll("input.question_input[type='text'][name]")];
        if (!inputs.length) return { error: "no_fib_inputs", qText };

        const blanks = inputs.map(inp => {
            const name  = inp.getAttribute("name");
            const value = (inp.value || inp.getAttribute("value") || "").trim();
            let correctHint = null;
            const parent = inp.closest("li, p, div") || inp.parentElement;
            if (parent) {
                const ca = parent.querySelector(".correct_answer, [data-correct]");
                if (ca) correctHint = normWS(ca.textContent || ca.value || "");
            }
            if (!correctHint) {
                correctHint = inp.getAttribute("data-correct") || null;
                if (correctHint) correctHint = correctHint.trim();
            }
            return { name, value, correctHint };
        });

        return { type: "fib", qText, qKey, isIncorrect, blanks };
    }

    function parseQuestionBlock(block) {
        const isIncorrect = block.classList.contains("incorrect") || !!block.querySelector(".answer_arrow.incorrect");
        let qText = "";
        const q1 = block.querySelector("[id^='question_'][id$='_question_text'].question_text");
        const q2 = block.querySelector(".original_question_text textarea[name='question_text']");
        if (q1 && normWS(q1.innerText || q1.textContent)) qText = q1.innerText || q1.textContent;
        else if (q2 && normWS(q2.value || q2.textContent)) qText = q2.value || q2.textContent;
        else {
            const h = block.querySelector(".question_text, .text, h3, h4, .name.question_name");
            if (h) qText = h.innerText || h.textContent || "";
        }
        qText = normWS(qText);
        if (!qText) return { error: "no_question_text" };

        const qType = detectQuestionType(block);
        if (qType === "fib") return parseQuestionBlockFIB(block, qText, isIncorrect);
        if (qType === "maq") return parseQuestionBlockMAQ(block, qText, isIncorrect);

        const answerBlocks = Array.from(block.querySelectorAll(".answers .answer"));
        if (!answerBlocks.length) return { error: "no_answers", qText };
        const chosenIdx = findChosenIndex(block, answerBlocks);
        if (chosenIdx < 0) return { error: "no_chosen", qText };
        const texts = answerBlocks.map(a => {
            const t = a.querySelector(SELECTORS.ANSWER_LABEL);
            return normWS(t && (t.innerText || t.textContent) || "");
        });
        return { type: "mcq", qText, qKey: qKeyOf(qText), isIncorrect, chosenIdx, chosenText: texts[chosenIdx] || "", answers: texts };
    }

    function harvestQACore(rootDoc = document) {
        const blocks = getAllQuestionBlocksOnReviewPage(rootDoc);
        const stats = {
            blockCount: blocks.length,
            learnedCorrect: 0, learnedWrong: 0,
            learnedMAQCorrect: 0, learnedMAQWrong: 0, learnedMAQHints: 0,
            learnedFIB: 0, skipped: 0,
            errNoQ: 0, errNoAns: 0, errNoChosen: 0
        };
        if (!blocks.length) return stats;

        const seen = new Set();
        for (const b of blocks) {
            const info = parseQuestionBlock(b);
            if (!info) { stats.skipped++; continue; }
            if (info.error) {
                if (info.error === "no_question_text") stats.errNoQ++;
                else if (info.error === "no_answers" || info.error === "no_fib_inputs") stats.errNoAns++;
                else if (info.error === "no_chosen") stats.errNoChosen++;
                stats.skipped++; continue;
            }
            if (seen.has(info.qKey)) { stats.skipped++; continue; }
            seen.add(info.qKey);

            if (info.type === "fib") {
                const existing = getFIBEntry(info.qKey);
                let alreadyHasAll = true;
                for (const blank of info.blanks) {
                    const savedVal = existing?.[blank.name]?.correct;
                    const toLearn = !info.isIncorrect ? (blank.correctHint || blank.value) : blank.correctHint;
                    if (toLearn && toLearn !== savedVal) alreadyHasAll = false;
                }
                if (alreadyHasAll) { stats.skipped++; continue; }

                let savedAny = false;
                for (const { name, value, correctHint } of info.blanks) {
                    const toSave = !info.isIncorrect ? (correctHint || value) : correctHint;
                    if (toSave && existing?.[name]?.correct !== toSave) {
                        setFIBCorrect(info.qKey, name, toSave);
                        stats.learnedFIB++; savedAny = true;
                    }
                }
                if (!savedAny) stats.skipped++;
                continue;
            }

            if (info.type === "maq") {
                setMAQQuestionRaw(info.qKey, info.qText);
                mergeMAQOptionsText(info.qKey, info.answers);

                let changed = false;
                for (const raw of info.markedCorrectTexts) {
                    if (addMAQCorrectItem(info.qKey, raw)) { stats.learnedMAQHints++; changed = true; }
                }
                for (const raw of info.markedWrongTexts) {
                    if (addMAQWrongItem(info.qKey, raw)) { stats.learnedMAQHints++; changed = true; }
                }

                if (!info.isIncorrect && info.chosenTexts.length) {
                    if (setMAQCorrectSet(info.qKey, info.chosenTexts)) { stats.learnedMAQCorrect++; changed = true; }
                } else if (info.isIncorrect && info.chosenTexts.length) {
                    if (addMAQWrongCombo(info.qKey, info.chosenTexts)) { stats.learnedMAQWrong++; changed = true; }
                }
                if (!changed) stats.skipped++;
                continue;
            }

            // MCQ
            setQuestionRaw(info.qKey, info.qText);
            mergeOptionsText(info.qKey, info.answers);
            if (info.isIncorrect) {
                const before = (loadMem()[info.qKey]?.wrong?.length) || 0;
                addWrongText(info.qKey, info.chosenText);
                const after = (loadMem()[info.qKey]?.wrong?.length) || 0;
                if (after > before) stats.learnedWrong++; else stats.skipped++;
            } else {
                const beforeHad = !!(loadMem()[info.qKey]?.correct?.n);
                setCorrectText(info.qKey, info.chosenText);
                const afterHad = !!(loadMem()[info.qKey]?.correct?.n);
                if (!beforeHad && afterHad) stats.learnedCorrect++; else stats.skipped++;
            }
        }
        updateMemStats();
        return stats;
    }

    function harvestQA() {
        const s = harvestQACore(document);
        if (!s.blockCount) { alert("Không tìm thấy block câu hỏi để thu thập."); return; }
        alert(
            `Harvest xong:\n` +
            `- MCQ correct:      ${s.learnedCorrect}\n` +
            `- MCQ wrong:        ${s.learnedWrong}\n` +
            `- MAQ correct set:  ${s.learnedMAQCorrect}\n` +
            `- MAQ wrong combo:  ${s.learnedMAQWrong}\n` +
            `- MAQ item hints:   ${s.learnedMAQHints}\n` +
            `- FIB blanks:       ${s.learnedFIB}\n` +
            `- Skipped:          ${s.skipped}\n` +
            `  └─ NoQ:${s.errNoQ}, NoAns:${s.errNoAns}, NoChosen:${s.errNoChosen}`
        );
    }

    async function autoHarvestAfterSubmit(latestRow) {
        // 1. Thử harvest trực tiếp từ DOM hiện tại nếu review hiển thị ngay trên trang
        let stats = harvestQACore(document);
        if (stats.blockCount > 0) return stats;

        // 2. Nếu review nằm ở trang /history?version=X -> fetch ngầm rồi parse
        if (latestRow && latestRow.historyUrl) {
            try {
                setStatus(`Đang học đáp án từ ${latestRow.attemptLabel || "latest"}...`);
                const res = await fetch(latestRow.historyUrl, { credentials: "same-origin" });
                if (res.ok) {
                    const html = await res.text();
                    const doc = new DOMParser().parseFromString(html, "text/html");
                    stats = harvestQACore(doc);
                }
            } catch (err) {
                console.warn("[QuizAuto] fetch history review failed:", err);
            }
        }
        return stats;
    }

    /* ===== Export từ PAGE ===== */
    function exportCorrectQAFromPage() {
        const blocks = getAllQuestionBlocksOnReviewPage(document);
        if (!blocks.length) { alert("Không tìm thấy block câu hỏi để export (page)."); return; }
        const dataset = []; const seen = new Set();
        let errNoQ = 0, errNoAns = 0, errNoChosen = 0, filteredIncorrect = 0, dedup = 0;
        for (const b of blocks) {
            const info = parseQuestionBlock(b);
            if (!info) continue;
            if (info.error) { if (info.error === "no_question_text") errNoQ++; else if (info.error === "no_answers" || info.error === "no_fib_inputs") errNoAns++; else if (info.error === "no_chosen") errNoChosen++; continue; }
            if (info.isIncorrect) { filteredIncorrect++; continue; }
            if (seen.has(info.qKey)) { dedup++; continue; }
            seen.add(info.qKey);
            if (info.type === "fib") {
                dataset.push({ type: "fib", question: info.qText, blanks: info.blanks.map(b => ({ name: b.name, correct: b.correctHint || b.value })) });
            } else if (info.type === "maq") {
                dataset.push({ type: "maq", question: info.qText, answers: info.answers, correctIndices: info.chosenIndices, correctTexts: info.chosenTexts });
            } else {
                dataset.push({ type: "mcq", question: info.qText, answers: info.answers, correctIndex: info.chosenIdx, correctText: info.chosenText });
            }
        }
        if (!dataset.length) { alert(`Không có câu đúng nào để export.\nSkipped -> NoQ:${errNoQ}, NoAns:${errNoAns}, NoChosen:${errNoChosen}, IncorrectFiltered:${filteredIncorrect}`); return; }
        downloadFile(JSON.stringify(dataset, null, 2), "quiz_correct_page.json", "application/json;charset=utf-8");
        alert(`Exported (page): ${dataset.length}.\nDedup:${dedup}, IncorrectFiltered:${filteredIncorrect}`);
    }

    /* ===== Export từ MEMORY ===== */
    function exportMemoryQA() {
        const mem = loadMem(); const maqMem = loadMAQMem(); const fibMem = loadFIBMem();
        const entries = [];
        for (const k in mem) {
            const e = mem[k];
            if (!e || !(e.correct && e.correct.n)) continue;
            const question = e.qRaw || k;
            let answersRaw = [];
            if (Array.isArray(e.options) && e.options.length) {
                const uniq = []; const seenN = new Set();
                for (const opt of e.options) { if (!opt || !opt.n || seenN.has(opt.n)) continue; seenN.add(opt.n); uniq.push(opt); }
                if (!uniq.some(o => sameText(o, e.correct))) uniq.unshift(e.correct);
                answersRaw = uniq.map(o => o.raw);
            } else {
                const wrongs = Array.isArray(e.wrong) ? e.wrong : [];
                const uniq = []; const seenSet = new Set();
                uniq.push(e.correct); seenSet.add(e.correct.n);
                for (const w of wrongs) { if (w && w.n && !seenSet.has(w.n)) { seenSet.add(w.n); uniq.push(w); } }
                answersRaw = uniq.map(o => o.raw);
            }
            let correctIndex = answersRaw.findIndex(r => sameText(normalizeText(r), e.correct));
            if (correctIndex < 0) { answersRaw = [e.correct.raw, ...answersRaw.filter(r => !sameText(normalizeText(r), e.correct))]; correctIndex = 0; }
            entries.push({ type: "mcq", question, answers: answersRaw, correctIndex, correctText: e.correct.raw });
        }
        for (const k in maqMem) {
            const e = maqMem[k];
            if (!e || !Array.isArray(e.correctSet) || !e.correctSet.length) continue;
            const question = e.qRaw || k;
            const uniq = []; const seenN = new Set();
            for (const opt of (e.options || [])) { if (opt && opt.n && !seenN.has(opt.n)) { seenN.add(opt.n); uniq.push(opt); } }
            for (const c of e.correctSet) { if (c && c.n && !seenN.has(c.n)) { seenN.add(c.n); uniq.push(c); } }
            const answersRaw = uniq.map(o => o.raw);
            const correctIndices = [], correctTexts = [];
            answersRaw.forEach((r, idx) => {
                if (e.correctSet.some(c => sameText(normalizeText(r), c))) {
                    correctIndices.push(idx); correctTexts.push(r);
                }
            });
            entries.push({ type: "maq", question, answers: answersRaw, correctIndices, correctTexts });
        }
        for (const k in fibMem) {
            const entry = fibMem[k];
            if (!entry) continue;
            const blanks = Object.entries(entry).map(([name, v]) => ({ name, correct: v.correct }));
            if (!blanks.length) continue;
            entries.push({ type: "fib", question: k, blanks });
        }
        if (!entries.length) { alert("Memory chưa có câu nào để export."); return; }
        downloadFile(JSON.stringify(entries, null, 2), "quiz_memory_export.json", "application/json;charset=utf-8");
        alert(`Exported from MEMORY: ${entries.length} items (MCQ + MAQ + FIB).`);
    }

    function downloadFile(content, filename, mime) {
        const blob = new Blob([content], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
        URL.revokeObjectURL(url);
    }

    /* ===== Memory stats ===== */
    function memStats() {
        const mem = loadMem();
        let total = 0, correctQ = 0, wrongQ = 0, wrongChoices = 0;
        for (const k in mem) {
            total++;
            if (mem[k]?.correct?.n) correctQ++;
            if (Array.isArray(mem[k]?.wrong) && mem[k].wrong.length) { wrongQ++; wrongChoices += mem[k].wrong.length; }
        }
        return { total, correctQ, wrongQ, wrongChoices };
    }
    function updateMemStats() {
        const el = document.getElementById("quiz-auto-memstats"); if (!el) return;
        const { total, correctQ, wrongQ, wrongChoices } = memStats();
        const maq = maqStats();
        const { qCount, blankCount } = fibStats();
        el.textContent =
            `📊 MCQ: ${total}Q (✓${correctQ} ✗${wrongQ}×${wrongChoices}) | ` +
            `MAQ: ${maq.total}Q (✓${maq.correctQ} ✗${maq.wrongCombos}) | ` +
            `FIB: ${qCount}Q (${blankCount}b)`;
    }

    /* ===== Resume loop (Answering <-> Waiting Result <-> Navigating) ===== */
    let isProcessing = false;
    async function resumeIfNeeded() {
        if (isProcessing) return;
        const st = loadState();
        if (!st.running) return;

        isProcessing = true;
        try {
            const phase = st.phase || "answering";

            /* --- PHASE 1: Vừa bấm "Take the Quiz Again", chờ trang quiz mới load --- */
            if (phase === "navigating_to_quiz") {
                const onSummary = isQuizSummaryPage();
                const hasSubmit = !!document.querySelector(SELECTORS.SUBMIT_BUTTON);
                const blocks = !onSummary ? getQuizQuestionBlocks() : [];

                if (!onSummary && (blocks.length > 0 || hasSubmit)) {
                    saveState({
                        ...st,
                        phase: "answering",
                        lastQHash: null,
                        navStartAt: 0,
                        retakeRetries: 0
                    });
                    return;
                }

                const elapsed = Date.now() - (st.navStartAt || Date.now());
                setStatus(`Đang mở lượt mới (#${st.attemptCount || 1})...`);
                if (elapsed > 15000) {
                    const takeBtn = findTakeAgainButton();
                    if (takeBtn && (st.retakeRetries || 0) < 1) {
                        saveState({ ...st, navStartAt: Date.now(), retakeRetries: (st.retakeRetries || 0) + 1 });
                        takeBtn.click();
                    } else {
                        clearState();
                        setStatus("Dừng: chờ trang quiz mới quá lâu.");
                    }
                }
                return;
            }

            /* --- PHASE 2: Đã Submit, chờ bảng điểm & nút Take the Quiz Again --- */
            if (phase === "waiting_result") {
                const table = findAttemptHistoryTable();
                const takeBtn = findTakeAgainButton();

                // Chưa rời khỏi trang /take hoặc bảng điểm chưa hiện
                if (!table) {
                    const waitMs = Date.now() - (st.submitWaitStart || Date.now());
                    if (takeBtn && waitMs > 3000 && !st.retakeUntilFull) {
                        clearState();
                        setStatus("Hoàn tất (không thấy bảng điểm).");
                        return;
                    }
                    setStatus(`Đang chờ bảng kết quả... (${Math.floor(waitMs / 1000)}s)`);
                    if (waitMs > 45000) {
                        clearState();
                        setStatus("Dừng: chờ bảng kết quả quá 45s.");
                    }
                    return;
                }

                // Đợi DOM hoàn chỉnh để tránh đọc thiếu dữ liệu review
                if (document.readyState !== "complete") return;

                const hist = parseAttemptHistory(table);
                const latestScoreStr = hist?.latest?.scoreInfo?.raw || "?";
                const latestAttempt  = hist?.latest?.attemptLabel || "";

                // Học đáp án của attempt mới nhất trước khi quyết định dừng hoặc làm lại
                if (st.autoHarvest && hist?.sig && st.harvestedSig !== hist.sig) {
                    await autoHarvestAfterSubmit(hist.latest);
                    if (!isRunning()) return;
                    const cur = loadState();
                    saveState({ ...cur, harvestedSig: hist.sig });
                }

                // Kiểm tra điều kiện dừng: xuất hiện 10/10 (hoặc full score X out of X)
                if (hist && hist.hasFull) {
                    const fullLabel = hist.fullRow?.scoreInfo?.raw || "10/10";
                    const attLabel  = hist.fullRow?.attemptLabel ? ` (${hist.fullRow.attemptLabel})` : "";
                    clearState();
                    setStatus(`🎉 Đạt ${fullLabel}${attLabel}! Đã dừng.`);
                    console.log(`[QuizAuto] STOP — đạt điểm tuyệt đối ${fullLabel}${attLabel}`);
                    return;
                }

                // Nếu không bật Retake vô tận thì dừng sau khi hiện bảng điểm
                if (!st.retakeUntilFull) {
                    clearState();
                    setStatus(`Hoàn tất! ${latestAttempt}: ${latestScoreStr}`);
                    return;
                }

                // Chưa đạt 10/10 -> chờ nút #take_quiz_link xuất hiện rồi bấm
                if (!takeBtn) {
                    const firstSeen = st.tableFirstSeenAt || Date.now();
                    if (!st.tableFirstSeenAt) saveState({ ...loadState(), tableFirstSeenAt: firstSeen });
                    const waited = Date.now() - firstSeen;
                    setStatus(`${latestAttempt}: ${latestScoreStr} — Chờ nút Take Again...`);
                    if (waited > 12000) {
                        clearState();
                        setStatus(`Dừng: không thấy nút Take Again (${latestAttempt}: ${latestScoreStr}).`);
                    }
                    return;
                }

                const waitBeforeRetake = Math.max(1000, Math.round((st.delay || 1.5) * 1000));
                setStatus(`${latestAttempt}: ${latestScoreStr} — Làm lại sau ${(waitBeforeRetake / 1000).toFixed(1)}s...`);
                await sleep(waitBeforeRetake);
                if (!isRunning()) return;

                const freshBtn = findTakeAgainButton();
                if (!freshBtn) {
                    clearState();
                    setStatus("Dừng: nút Take Again biến mất.");
                    return;
                }

                saveState({
                    ...loadState(),
                    phase: "navigating_to_quiz",
                    remaining: st.numQuestions || 1,
                    lastQHash: null,
                    attemptCount: (st.attemptCount || 0) + 1,
                    navStartAt: Date.now(),
                    retakeRetries: 0,
                    tableFirstSeenAt: 0
                });
                freshBtn.click();
                return;
            }

            /* --- PHASE 3: Đang trả lời câu hỏi trên trang /take --- */
            // Nếu đang ở trang tổng kết (có bảng điểm hoặc nút Take Again) thì chuyển sang phase waiting_result
            if (isQuizSummaryPage()) {
                saveState({ ...st, phase: "waiting_result", submitWaitStart: Date.now(), tableFirstSeenAt: 0 });
                return;
            }

            let q;
            try { q = getQuestionText(); } catch { return; }
            if (st.lastQHash && st.lastQHash === strHash(q)) return;

            const qtext = await runOnce();
            if (!isRunning()) return;

            const newHash = strHash(qtext);
            const remain = Math.max(0, (st.remaining || 1) - 1);

            if (remain <= 0) {
                setStatus("Done -> Submitting...");
                await sleep(1000);
                if (!isRunning()) return;

                const submitted = clickSubmit();
                if (!submitted) {
                    clearState();
                    return;
                }
                if (st.retakeUntilFull || st.autoHarvest) {
                    saveState({
                        ...loadState(),
                        phase: "waiting_result",
                        remaining: 0,
                        lastQHash: newHash,
                        submitWaitStart: Date.now(),
                        tableFirstSeenAt: 0,
                        harvestedSig: ""
                    });
                } else {
                    clearState();
                }
                return;
            }

            saveState({ ...st, phase: "answering", remaining: remain, lastQHash: newHash });
            await sleep((st.delay || 0) * 1000);
            if (!isRunning()) return;
            clickNext();
        } catch (e) {
            console.error("[QuizAuto] resume error:", e);
        } finally {
            isProcessing = false;
        }
    }

    /* ===== UI ===== */
    function mountWhenBodyReady(cb) {
        if (document.body) { cb(); return; }
        const iv = setInterval(() => { if (document.body) { clearInterval(iv); cb(); } }, 50);
    }

    function setStatus(s) {
        sessionStorage.setItem(SS_LAST_STATUS, s);
        const lab = document.getElementById("quiz-auto-status");
        if (lab) lab.textContent = s;
    }

    function addUI() {
        if (document.getElementById("quiz-auto-panel")) return;
        const panel = document.createElement("div");
        panel.id = "quiz-auto-panel";
        Object.assign(panel.style, {
            position: "fixed", right: "16px", bottom: "16px", zIndex: 2147483647,
            background: "rgba(17,24,39,.93)", color: "#fff", padding: "12px",
            borderRadius: "12px", width: "355px",
            fontFamily: "system-ui,-apple-system,Segoe UI,Roboto,sans-serif",
            boxShadow: "0 2px 12px rgba(0,0,0,.35)", display: "flex", flexDirection: "column", gap: "8px"
        });

        const title = document.createElement("div");
        title.textContent = "🤖 Quiz Auto v4.2";
        Object.assign(title.style, { fontWeight: "700", fontSize: "13px", letterSpacing: ".03em" });

        const memstats = document.createElement("div");
        memstats.id = "quiz-auto-memstats";
        Object.assign(memstats.style, { fontSize: "11px", opacity: "0.85", lineHeight: "1.5" });

        const row1 = document.createElement("div");
        Object.assign(row1.style, { display: "grid", gridTemplateColumns: "auto 1fr auto 1fr", gap: "8px", alignItems: "center" });
        const labN = document.createElement("div"); labN.textContent = "#Q";
        const inN  = document.createElement("input"); inN.type = "number"; inN.min = "1"; inN.step = "1"; inN.value = localStorage.getItem(LS_NQ) ?? "1";
        Object.assign(inN.style, { width: "100%", padding: "6px", borderRadius: "8px", border: "1px solid #374151", background: "#111827", color: "#fff" });
        let savedD = 2;
        const savedDRaw = localStorage.getItem(LS_DELAY);
        if (savedDRaw !== null) savedD = parseFloat(savedDRaw); else localStorage.setItem(LS_DELAY, "2");
        const labD = document.createElement("div"); labD.textContent = "Delay(s)";
        const inD  = document.createElement("input"); inD.type = "number"; inD.min = "0"; inD.step = "0.5"; inD.value = savedD;
        Object.assign(inD.style, { width: "100%", padding: "6px", borderRadius: "8px", border: "1px solid #374151", background: "#111827", color: "#fff" });
        row1.append(labN, inN, labD, inD);

        // Toggles: Retake đến 10/10 & Tự Harvest
        const rowOpts = document.createElement("div");
        Object.assign(rowOpts.style, { display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" });

        const makeToggle = (id, key, defaultOn, labelText) => {
            const wrap = document.createElement("label");
            Object.assign(wrap.style, { display: "flex", alignItems: "center", gap: "6px", cursor: "pointer", userSelect: "none" });
            const cb = document.createElement("input");
            cb.type = "checkbox"; cb.id = id;
            const stored = localStorage.getItem(key);
            cb.checked = stored === null ? defaultOn : stored === "1";
            cb.onchange = () => localStorage.setItem(key, cb.checked ? "1" : "0");
            const txt = document.createElement("span"); txt.textContent = labelText;
            wrap.append(cb, txt);
            return { wrap, cb };
        };

        const retakeOpt      = makeToggle("quiz-auto-retake", LS_RETAKE, true, "∞ Retake vô tận đến khi đạt 10/10");
        const autoHarvestOpt = makeToggle("quiz-auto-autoharvest", LS_AUTOHARVEST, true, "Tự Harvest sau mỗi lần Submit");
        rowOpts.append(retakeOpt.wrap, autoHarvestOpt.wrap);

        const row2 = document.createElement("div");
        Object.assign(row2.style, { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" });
        const btnStart = document.createElement("button"); btnStart.textContent = "▶ Start Loop";
        Object.assign(btnStart.style, { padding: "8px", border: "none", borderRadius: "8px", background: "#4f46e5", color: "#fff", fontWeight: "700", cursor: "pointer" });
        const btnStop  = document.createElement("button"); btnStop.textContent = "⏹ Stop";
        Object.assign(btnStop.style, { padding: "8px", border: "none", borderRadius: "8px", background: "#ef4444", color: "#fff", fontWeight: "700", cursor: "pointer" });
        row2.append(btnStart, btnStop);

        const btnHarvest = document.createElement("button"); btnHarvest.textContent = "📥 Harvest Q/A (review page)";
        Object.assign(btnHarvest.style, { padding: "8px", border: "none", borderRadius: "8px", background: "#2563eb", color: "#fff", fontWeight: "700", cursor: "pointer", width: "100%" });

        const btnExport = document.createElement("button"); btnExport.textContent = "💾 Export Memory";
        Object.assign(btnExport.style, { padding: "8px", border: "none", borderRadius: "8px", background: "#7c3aed", color: "#fff", fontWeight: "700", cursor: "pointer", width: "100%" });

        const btnDelete = document.createElement("button"); btnDelete.textContent = "🗑 Delete ALL Memory";
        Object.assign(btnDelete.style, { padding: "8px", border: "none", borderRadius: "8px", background: "#9ca3af", color: "#111827", fontWeight: "800", cursor: "pointer", width: "100%" });

        const status = document.createElement("div");
        status.id = "quiz-auto-status";
        status.textContent = sessionStorage.getItem(SS_LAST_STATUS) || "Idle";
        Object.assign(status.style, { fontSize: "12px", opacity: "0.9", wordBreak: "break-word" });

        btnStart.onclick = () => {
            const n = Math.max(1, parseInt(inN.value || "1", 10));
            const d = Math.max(0, parseFloat(inD.value || "0"));
            const retakeUntilFull = retakeOpt.cb.checked;
            const autoHarvest = autoHarvestOpt.cb.checked;

            localStorage.setItem(LS_NQ, String(n));
            localStorage.setItem(LS_DELAY, String(d));
            localStorage.setItem(LS_RETAKE, retakeUntilFull ? "1" : "0");
            localStorage.setItem(LS_AUTOHARVEST, autoHarvest ? "1" : "0");

            const startPhase = isQuizSummaryPage() ? "waiting_result" : "answering";
            saveState({
                running: true,
                phase: startPhase,
                numQuestions: n,
                remaining: n,
                delay: d,
                retakeUntilFull,
                autoHarvest,
                lastQHash: null,
                attemptCount: 0,
                submitWaitStart: Date.now(),
                tableFirstSeenAt: 0,
                harvestedSig: "",
                navStartAt: 0,
                retakeRetries: 0
            });
            setStatus(`Running (${retakeUntilFull ? "∞ → 10/10" : `${n}q`}, ${d}s)`);
            resumeIfNeeded();
        };

        btnStop.onclick = () => { clearState(); setStatus("Stopped"); };
        btnHarvest.onclick = harvestQA;
        btnExport.onclick = exportMemoryQA;
        btnDelete.onclick = () => {
            if (!confirm("Xoá toàn bộ memory (MCQ + MAQ + FIB)?")) return;
            localStorage.removeItem(LS_MEM);
            localStorage.removeItem(LS_MAQMEM);
            localStorage.removeItem(LS_FIBMEM);
            updateMemStats();
            alert("Đã xoá toàn bộ memory.");
        };

        panel.append(title, memstats, row1, rowOpts, row2, btnHarvest, btnExport, btnDelete, status);
        mountWhenBodyReady(() => { document.body.appendChild(panel); updateMemStats(); });
    }

    (function bootstrapUI() {
        if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", addUI, { once: true });
        else addUI();
    })();
    (function autoResume() {
        setTimeout(() => {
            setInterval(() => {
                const st = loadState();
                if (!st.running) return;
                updateMemStats();
                resumeIfNeeded();
            }, 250);
        }, 800);
    })();
})();
