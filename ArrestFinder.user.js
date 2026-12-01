// ==UserScript==
// @name         ArrestFinder
// @author       Sin_Vida (Craezin)
// @namespace    https://www.torn.com/
// @version      1.9.1
// @description  Scores a player as an arrest target from 1 (unlikely) to 5 (very likely) using their jail and crime stats over the last 14 days.
// @match        https://www.torn.com/profiles.php*
// @downloadURL  https://github.com/Craezin/ArrestFinder/raw/refs/heads/main/ArrestFinder.user.js
// @updateURL    https://github.com/Craezin/ArrestFinder/raw/refs/heads/main/ArrestFinder.user.js
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @grant        GM_setClipboard
// @connect      api.torn.com
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    // ─── Settings ─────────────────────────────────────────────────────────────
    const API_KEY_STORAGE = 'arrestfinder_apikey';
    const CACHE_STORAGE   = 'arrestfinder_cache';
    const CACHE_LIFETIME  = 60 * 60 * 1000;   // reuse a player's stats for 1 hour
    const DAY_SECONDS     = 24 * 60 * 60;
    const CRIME_TYPES     = ['vandalism', 'theft', 'counterfeiting', 'fraud', 'illicitservices', 'cybercrime', 'extortion', 'illegalproduction'];
    const REQUESTED_STATS = ['jailed', 'nerverefills', ...CRIME_TYPES];

    const STAT_LABELS = {
        jailed: 'Times Jailed', crimes: 'Criminal Offenses', vandalism: 'Vandalism', theft: 'Theft',
        counterfeiting: 'Counterfeiting', fraud: 'Fraud', illicitservices: 'Illicit Services', cybercrime: 'Cybercrime',
        extortion: 'Extortion', illegalproduction: 'Illegal Production', nerverefills: 'Nerve Refills',
    };

    const COLORS = {
        green: '#2ecc71', amber: '#f39c12', red: '#e74c3c', accent: '#3498db',
        text: '#e0e0e0', muted: '#888', border: '#3d3d3d', bg: '#1a1a1a', bgAlt: '#252525', header: '#2c2c2c',
    };

    const SCORE_STYLES = {
        1: { label: 'Very unlikely', color: '#e74c3c' },
        2: { label: 'Unlikely',      color: '#e67e22' },
        3: { label: 'Possible',      color: '#f1c40f' },
        4: { label: 'Likely',        color: '#7ed957' },
        5: { label: 'Very likely',   color: '#2ecc71' },
    };

    // ─── Storage & network (GM_* with fallbacks for TornPDA) ──────────────────
    const HAS_GM = {
        get: typeof GM_getValue === 'function', set: typeof GM_setValue === 'function', del: typeof GM_deleteValue === 'function',
        xhr: typeof GM_xmlhttpRequest === 'function', menu: typeof GM_registerMenuCommand === 'function',
        clipboard: typeof GM_setClipboard === 'function',
    };

    // Some mobile userscript engines (e.g. TornPDA) don't define document.currentScript.
    if (typeof document.currentScript === 'undefined') {
        Object.defineProperty(document, 'currentScript', { value: null, configurable: true });
    }

    // Saved settings live in GM storage, or browser storage when GM_* isn't available.
    function readSetting(name, fallbackStore = localStorage) {
        if (HAS_GM.get) return GM_getValue(name, '');
        try { return fallbackStore.getItem(name) || ''; } catch { return ''; }
    }

    function writeSetting(name, value, fallbackStore = localStorage) {
        if (HAS_GM.set) return value || !HAS_GM.del ? GM_setValue(name, value) : GM_deleteValue(name);
        try { value ? fallbackStore.setItem(name, value) : fallbackStore.removeItem(name); } catch { /* storage unavailable */ }
    }

    // The API key falls back to sessionStorage so it isn't kept on shared devices.
    const getApiKey = () => readSetting(API_KEY_STORAGE, sessionStorage);
    const setApiKey = (key) => writeSetting(API_KEY_STORAGE, key, sessionStorage);

    // ─── Cache: { [playerId]: { savedAt, snapshots: [now, weekAgo, twoWeeksAgo] } } ──
    function loadCache() {
        try { return JSON.parse(readSetting(CACHE_STORAGE) || '{}'); } catch { return {}; }
    }

    function getCachedEntry(playerId) {
        const entry = loadCache()[playerId];
        return entry && Date.now() - entry.savedAt < CACHE_LIFETIME ? entry : null;
    }

    function cacheSnapshots(playerId, snapshots) {
        const cache = loadCache();
        for (const id in cache) if (Date.now() - cache[id].savedAt >= CACHE_LIFETIME) delete cache[id];   // drop expired players
        cache[playerId] = { savedAt: Date.now(), snapshots };
        writeSetting(CACHE_STORAGE, JSON.stringify(cache));
    }

    function fetchJson(url) {
        return new Promise((resolve, reject) => {
            const parse = (text) => { try { resolve(JSON.parse(text)); } catch { reject(new Error('JSON parse error')); } };
            if (HAS_GM.xhr) {
                GM_xmlhttpRequest({ method: 'GET', url, timeout: 15000,
                    onload: (res) => parse(res.responseText),
                    onerror: () => reject(new Error('Network error')),
                    ontimeout: () => reject(new Error('Request timed out')) });
                return;
            }
            const xhr = new XMLHttpRequest();
            xhr.open('GET', url, true);
            xhr.timeout = 15000;
            xhr.onload = () => (xhr.status >= 200 && xhr.status < 300) ? parse(xhr.responseText) : reject(new Error(`HTTP ${xhr.status}`));
            xhr.onerror = () => reject(new Error('Network error'));
            xhr.ontimeout = () => reject(new Error('Request timed out'));
            xhr.send();
        });
    }

    // Fetches a player's stats as they were `daysAgo` days ago (0 = now).
    async function fetchStats(playerId, apiKey, daysAgo) {
        const timestamp = Math.floor(Date.now() / 1000) - daysAgo * DAY_SECONDS;
        const url = `https://api.torn.com/v2/user/${playerId}/personalstats`
            + `?stat=${REQUESTED_STATS.join(',')}&timestamp=${timestamp}&comment=ArrestFinder&key=${apiKey}`;
        const json = await fetchJson(url);
        if (json.error) throw new Error(`API error ${json.error.code}: ${json.error.error}`);

        const stats = {};
        for (const { name, value } of json.personalstats ?? []) stats[name] = value;
        stats.crimes = CRIME_TYPES.reduce((total, type) => total + (stats[type] ?? 0), 0);
        return stats;
    }

    // ─── Copy result for the Arrests sheet ───────────────────────────────────
    // Each ✓/✗ copies one tab-separated row matching SHEET_HEADER (Level and 1m jail are
    // left blank: the 3 API calls don't cover them). Result is always the last column.
    const SHEET_HEADER = ['Username', 'Level', 'Script Verdict',
        'Times Jailed (7d Δ)', 'Times Jailed (14d Δ)', 'Times Jailed (1m Δ)', 'Total Crimes (7d Δ)', 'Total Crimes (14d Δ)',
        ...[...CRIME_TYPES, 'nerverefills'].flatMap((stat) => [`${STAT_LABELS[stat]} (7d Δ)`, `${STAT_LABELS[stat]} (14d Δ)`]),
        'Result'];

    function buildSheetRow(playerName, verdict, [now, weekAgo, twoWeeksAgo], result) {
        const gained = (stat, since) => now[stat] == null || since[stat] == null ? '' : now[stat] - since[stat];
        const bothWindows = (stat) => [gained(stat, weekAgo), gained(stat, twoWeeksAgo)];
        return [playerName, '', verdict, ...bothWindows('jailed'), '', ...bothWindows('crimes'),
            ...[...CRIME_TYPES, 'nerverefills'].flatMap(bothWindows), result].join('\t');
    }

    // Tries each way of copying in turn. Returns false if the browser blocked all of them.
    async function copyToClipboard(text) {
        if (HAS_GM.clipboard) { GM_setClipboard(text, 'text'); return true; }
        try { await navigator.clipboard.writeText(text); return true; } catch { /* try the older way */ }
        const box = Object.assign(document.createElement('textarea'), { value: text });
        document.body.appendChild(box);
        box.select();
        const copied = document.execCommand('copy');
        box.remove();
        return copied;
    }

    // ─── Scoring ──────────────────────────────────────────────────────────────
    /**
     * Scores a target from 1 (worst) to 5 (best), based on 149 historical arrests.
     *
     * Normally reads the last 14 days. If they were jailed in that time, it reads the last
     * 7 days instead (activity since the jail), with the crime-volume thresholds halved.
     *
     *   Crime volume      14d: <400: 0 · 400–599: +1 · 600–799: +2 · 800–999: +3 · 1000+: +4
     *                      7d: <200: 0 · 200–299: +1 · 300–399: +2 · 400–499: +3 ·  500+: +4
     *   Jailed in 14d     −1
     *   Variety           +1 if 3+ crime types each make up ≥5% of crimes in the window
     *   Theft focus       +1 if theft is ≥50% of crimes in the window
     *   Low-value focus   −1 if fraud or vandalism is ≥50% of crimes in the window
     *
     *   Score = points + 1, clamped to 1–5. Jailed in the last 7 days caps it at 1.
     */
    function scoreTarget(now, weekAgo, twoWeeksAgo) {
        const gained = (stat, since) => Math.max(0, (now[stat] ?? 0) - (since[stat] ?? 0));
        const jailedTwoWeeks = gained('jailed', twoWeeksAgo);
        const window = jailedTwoWeeks > 0 ? '7d' : '14d';
        const since = window === '7d' ? weekAgo : twoWeeksAgo;
        const volumeThresholds = window === '7d' ? [200, 300, 400, 500] : [400, 600, 800, 1000];

        const crimes = gained('crimes', since);
        const shareOf = (type) => crimes > 0 ? gained(type, since) / crimes : 0;
        const pct = (type) => `${Math.round(shareOf(type) * 100)}%`;
        const reasons = [];   // { from, text, effect } — from is '7d'/'14d', effect is +n / −n points, or 'cap'
        const add = (from, text, effect) => { reasons.push({ from, text, effect }); return typeof effect === 'number' ? effect : 0; };

        // Table cells that affected the score, e.g. marks['14d'].fraud = 'bad'. 'bad' always wins over 'good'.
        const marks = { '7d': {}, '14d': {} };
        const mark = (column, stat, tone) => { if (marks[column][stat] !== 'bad') marks[column][stat] = tone; };

        let points = add(window, `${formatNumber(crimes)} Crimes`, volumeThresholds.filter((min) => crimes >= min).length);
        mark(window, 'crimes', points > 0 ? 'good' : 'bad');

        if (jailedTwoWeeks > 0) { points += add('14d', `Jailed ${jailedTwoWeeks}×`, -1); mark('14d', 'jailed', 'bad'); }

        const activeTypes = CRIME_TYPES.filter((type) => shareOf(type) >= 0.05);
        if (activeTypes.length >= 3) {
            points += add(window, `${activeTypes.length} Types`, 1);
            activeTypes.forEach((type) => mark(window, type, 'good'));
        }

        if (shareOf('theft') >= 0.5) { points += add(window, `Theft ${pct('theft')}`, 1); mark(window, 'theft', 'good'); }

        const lowValueType = ['fraud', 'vandalism'].find((type) => shareOf(type) >= 0.5);
        if (lowValueType) { points += add(window, `${STAT_LABELS[lowValueType]} ${pct(lowValueType)}`, -1); mark(window, lowValueType, 'bad'); }

        let score = Math.min(5, Math.max(1, points + 1));
        const jailedWeek = gained('jailed', weekAgo);
        if (jailedWeek > 0) { score = 1; add('7d', `Jailed ${jailedWeek}×`, 'cap'); mark('7d', 'jailed', 'bad'); }
        return { score, reasons, marks };
    }

    // ─── Display helpers ──────────────────────────────────────────────────────
    function formatNumber(n) {
        return n == null ? '—' : Number(n).toLocaleString();
    }

    function buildReasonChips(reasons) {
        return reasons.map(({ from, text, effect }) => {
            const label = effect === 'cap' ? 'cap 1' : effect > 0 ? `+${effect}` : effect < 0 ? `−${-effect}` : '+0';
            const color = effect === 'cap' || effect < 0 ? COLORS.red : effect > 0 ? COLORS.green : COLORS.muted;
            return `<span class="af-chip"><span class="af-chip-from">${from} |</span> ${text} <b style="color:${color}">${label}</b></span>`;
        }).join('');
    }

    // Each window cell shows how much the stat went up (these stats never go down), plus for crime
    // types their share of all crimes in that window.
    // Colours: green/red = changed the score (red wins), amber = went up, grey = no change.
    function buildStatsTable([now, weekAgo, twoWeeksAgo], marks) {
        const TONE_COLORS = { good: COLORS.green, bad: COLORS.red };
        const windowCell = (stat, past, window) => {
            if (now[stat] == null || past[stat] == null) return '—';
            const change = now[stat] - past[stat];
            const crimesInWindow = now.crimes - past.crimes;
            const share = CRIME_TYPES.includes(stat) && crimesInWindow > 0 ? ` (${Math.round((change / crimesInWindow) * 100)}%)` : '';
            const scoreColor = TONE_COLORS[marks[window][stat]];
            const color = scoreColor ?? (change > 0 ? COLORS.amber : COLORS.muted);
            return `<span class="af-change${scoreColor ? ' af-marked' : ''}" style="color:${color}">+${formatNumber(change)}${share}</span>`;
        };
        const rows = ['jailed', 'crimes', ...CRIME_TYPES, 'nerverefills'].map((stat) => {
            const bold = stat === 'jailed' || stat === 'crimes' ? ' af-bold' : '';
            return `<tr>
                <td class="af-stat-name${bold}">${STAT_LABELS[stat]}</td>
                <td class="${bold}">${formatNumber(now[stat])}</td>
                <td>${windowCell(stat, weekAgo, '7d')}</td>
                <td>${windowCell(stat, twoWeeksAgo, '14d')}</td>
            </tr>`;
        }).join('');

        return `<div class="af-section-label">Stat Breakdown</div>
            <table class="af-table">
                <thead><tr><th>Stat</th><th>Now</th><th>7d</th><th>14d</th></tr></thead>
                <tbody>${rows}</tbody>
            </table>`;
    }

    function injectStyles() {
        const style = document.createElement('style');
        style.textContent = `
            #af-panel { font-size: 13px; background: ${COLORS.bg}; border: 1px solid ${COLORS.border}; border-radius: 6px;
                margin-top: 10px; color: ${COLORS.text}; overflow: hidden; width: 100%; clear: both; box-sizing: border-box; }
            #af-panel .af-header { background: ${COLORS.header}; padding: 8px 12px; display: flex; justify-content: space-between;
                align-items: center; border-bottom: 1px solid ${COLORS.border}; cursor: pointer; user-select: none; }
            #af-panel .af-title { font-weight: bold; color: ${COLORS.accent}; letter-spacing: 0.4px; }
            #af-panel .af-toggle { font-size: 11px; color: ${COLORS.muted}; transition: transform 0.2s; }
            #af-panel.af-collapsed .af-toggle { transform: rotate(-90deg); }
            #af-panel.af-collapsed .af-body { display: none; }
            #af-panel .af-body { padding: 10px 12px; }
            #af-panel .af-status { color: ${COLORS.muted}; font-size: 12px; margin-bottom: 8px; }
            #af-panel .af-score-box { border: 2px solid; border-radius: 5px; padding: 10px 14px; margin-bottom: 10px;
                font-weight: bold; font-size: 15px; text-align: center; }
            #af-panel .af-header-right { display: flex; align-items: center; gap: 8px; }
            #af-panel .af-pill { padding: 2px 8px; border-radius: 10px; font-size: 12px; font-weight: bold; }
            #af-panel .af-reasons { display: flex; flex-wrap: wrap; justify-content: center; gap: 4px; margin-top: 6px; }
            #af-panel .af-chip { font-size: 11px; font-weight: normal; color: ${COLORS.text}; background: #ffffff14;
                border-radius: 10px; padding: 2px 8px; white-space: nowrap; }
            #af-panel .af-chip-from { color: ${COLORS.muted}; }
            #af-panel .af-meta { display: flex; justify-content: flex-end; align-items: center; gap: 8px;
                font-size: 11px; color: ${COLORS.muted}; margin: -4px 0 6px; }
            #af-panel .af-refresh { all: unset; color: ${COLORS.accent}; cursor: pointer; font-size: 11px; }
            #af-panel .af-log { display: flex; align-items: center; gap: 6px; margin-top: 10px; }
            #af-panel .af-payout { flex: 1; min-width: 0; background: ${COLORS.bgAlt}; color: ${COLORS.text}; border: 1px solid ${COLORS.border};
                border-radius: 4px; padding: 4px 8px; font-size: 12px; }
            #af-panel .af-log-note { font-size: 11px; color: ${COLORS.muted}; text-align: right; margin-top: 4px; min-height: 14px; }
            #af-panel .af-copy-box { display: block; width: 100%; box-sizing: border-box; margin-top: 4px; height: 40px; font-size: 11px;
                background: ${COLORS.bgAlt}; color: ${COLORS.text}; border: 1px solid ${COLORS.border}; }
            #af-panel .af-log-btn { all: unset; color: #fff; font-size: 12px; font-weight: bold; padding: 4px 10px;
                border-radius: 4px; cursor: pointer; }
            #af-panel .af-key-btn { margin-left: 8px; background: ${COLORS.accent}; color: #fff; border: none; padding: 3px 10px;
                border-radius: 4px; font-size: 12px; font-weight: bold; cursor: pointer; }
            #af-panel .af-section-label { font-size: 11px; color: ${COLORS.muted}; text-transform: uppercase; letter-spacing: 0.5px;
                margin: 8px 0 4px; font-weight: bold; }
            #af-panel .af-table { width: 100%; border-collapse: collapse; font-size: 12px; }
            #af-panel .af-table th { background: ${COLORS.bgAlt}; color: ${COLORS.muted}; text-align: left; padding: 5px 8px;
                border-bottom: 1px solid ${COLORS.border}; text-transform: uppercase; font-size: 10px; letter-spacing: 0.5px; white-space: nowrap; }
            #af-panel .af-table td { padding: 5px 8px; border-bottom: 1px solid #2a2a2a; color: ${COLORS.text}; }
            #af-panel .af-table tr:last-child td { border-bottom: none; }
            #af-panel .af-table tr:nth-child(even) td { background: ${COLORS.bgAlt}; }
            #af-panel .af-stat-name { font-weight: bold; color: #bbb; }
            #af-panel .af-bold { color: #fff; font-weight: bold; }
            #af-panel .af-change { font-size: 12px; }
            #af-panel .af-marked { font-weight: bold; }
            #af-panel .af-spinner { display: inline-block; width: 12px; height: 12px; border: 2px solid #555; border-top-color: ${COLORS.accent};
                border-radius: 50%; animation: af-spin 0.7s linear infinite; vertical-align: middle; margin-right: 6px; }
            @keyframes af-spin { to { transform: rotate(360deg); } }
        `;
        document.head.appendChild(style);
    }

    // ─── Panel ────────────────────────────────────────────────────────────────
    const getTitleBar = () => document.querySelector('div.content-title.m-bottom10');

    function renderPanel(playerId) {
        const titleBar = getTitleBar();
        document.getElementById('af-panel')?.remove();

        const panel = document.createElement('div');
        panel.id = 'af-panel';
        panel.className = 'af-collapsed';
        panel.innerHTML = `
            <div class="af-header"><span class="af-title">🚔 ArrestFinder</span>
                <span class="af-header-right"><span class="af-pill" hidden></span><span class="af-toggle">▼</span></span></div>
            <div class="af-body"><div class="af-status"></div><div class="af-result"></div></div>`;
        panel.querySelector('.af-header').addEventListener('click', () => panel.classList.toggle('af-collapsed'));
        titleBar.appendChild(panel);

        const status = panel.querySelector('.af-status');
        const apiKey = getApiKey();
        if (!apiKey) {
            status.innerHTML = `<span style="color:${COLORS.red}">⚠ API Key Missing</span><button class="af-key-btn">Set API Key</button>`;
            status.querySelector('button').addEventListener('click', () => promptForKey(playerId));
            return;
        }
        analyze(playerId, apiKey, panel);
    }

    async function analyze(playerId, apiKey, panel, forceRefresh = false) {
        const status = panel.querySelector('.af-status');
        const result = panel.querySelector('.af-result');
        let entry = forceRefresh ? null : getCachedEntry(playerId);
        const fromCache = Boolean(entry);

        if (!entry) {
            const snapshots = [];
            result.innerHTML = '';
            status.hidden = false;
            for (const [daysAgo, label] of [[0, 'current stats'], [7, 'stats from 7 days ago'], [14, 'stats from 14 days ago']]) {
                status.innerHTML = `<span class="af-spinner"></span>Fetching ${label}…`;
                try {
                    snapshots.push(await fetchStats(playerId, apiKey, daysAgo));
                } catch (err) {
                    status.textContent = `❌ ${err.message}`;
                    return;
                }
            }
            cacheSnapshots(playerId, snapshots);
            entry = { savedAt: Date.now(), snapshots };
        }
        status.hidden = true;

        const { score, reasons, marks } = scoreTarget(...entry.snapshots);
        const { label, color } = SCORE_STYLES[score];
        const textColor = score === 3 || score === 4 ? '#1a1a1a' : '#fff';
        const minutesOld = Math.floor((Date.now() - entry.savedAt) / 60000);

        result.innerHTML = `
            <div class="af-score-box" style="color:${color}; border-color:${color}; background:${color}22">
                Arrest score ${score}/5 · ${label}<div class="af-reasons">${buildReasonChips(reasons)}</div>
            </div>
            <div class="af-meta"><span>${fromCache ? 'Cached · ' : ''}${minutesOld < 1 ? 'just now' : `${minutesOld} min ago`}</span>
                <button type="button" class="af-refresh">↻ Refresh</button></div>
            ${buildStatsTable(entry.snapshots, marks)}
            <div class="af-log">
                <input type="text" class="af-payout" placeholder="Payout, e.g. 1.2m" inputmode="text" autocomplete="off">
                <button type="button" class="af-log-btn" data-success="1" style="background:${COLORS.green}">✓ Success</button>
                <button type="button" class="af-log-btn" data-success="" style="background:${COLORS.red}">✗ Failed</button>
            </div>
            <div class="af-log-note"></div>`;
        result.querySelector('.af-refresh').addEventListener('click', () => analyze(playerId, apiKey, panel, true));

        // ✓ Success / ✗ Failed copy a tab-separated row to paste into the Arrests sheet.
        const payoutInput = result.querySelector('.af-payout');
        const note = result.querySelector('.af-log-note');
        const playerName = document.title.match(/^(.+?)'s Profile/)?.[1] ?? playerId;
        result.querySelectorAll('.af-log-btn').forEach((button) => button.addEventListener('click', async () => {
            const success = Boolean(button.dataset.success);
            const payout = payoutInput.value.trim().toLowerCase();
            if (success && !payout) {
                note.textContent = 'Enter the payout first.';
                payoutInput.focus();
                return;
            }
            const row = buildSheetRow(playerName, `${score}/5 · ${label}`, entry.snapshots, success ? payout : 'No');
            if (await copyToClipboard(row)) {
                note.textContent = `${success ? `✓ Success (${payout})` : '✗ Failed'} copied — paste it into the sheet.`;
            } else {
                note.innerHTML = 'Couldn\'t copy automatically. Select and copy this:<textarea class="af-copy-box" readonly></textarea>';
                const box = note.querySelector('textarea');
                box.value = row;
                box.select();
            }
        }));

        const pill = panel.querySelector('.af-pill');
        Object.assign(pill.style, { background: color, color: textColor });
        pill.textContent = `${score}/5 · ${label}`;
        pill.hidden = false;
    }

    function promptForKey(playerId) {
        const input = prompt('ArrestFinder — Enter your Torn API v2 key:\n(Leave blank to clear the saved key)', getApiKey());
        if (input === null) return;
        setApiKey(input.trim());
        if (playerId && getTitleBar()) renderPanel(playerId);
    }

    // ─── Start ────────────────────────────────────────────────────────────────
    function init() {
        const params = new URLSearchParams(location.search);
        const playerId = params.get('XID') || params.get('xid');

        if (HAS_GM.menu) {
            GM_registerMenuCommand('🔑 Set API Key', () => promptForKey(playerId));
            GM_registerMenuCommand('📋 Copy Sheet Header', async () => {
                alert(await copyToClipboard(SHEET_HEADER.join('\t'))
                    ? 'ArrestFinder: Header row copied. Paste it into row 1 of your sheet.'
                    : `ArrestFinder: Couldn't copy. Header row:\n\n${SHEET_HEADER.join(' | ')}`);
            });
            GM_registerMenuCommand('🗑️ Clear API Key', () => {
                if (!confirm('ArrestFinder: Clear the saved API key?')) return;
                setApiKey('');
                if (playerId && getTitleBar()) renderPanel(playerId);
            });
        }
        if (!playerId) return;

        injectStyles();
        const waitForTitleBar = () => getTitleBar() ? renderPanel(playerId) : setTimeout(waitForTitleBar, 300);
        waitForTitleBar();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
