/**
 * 《救護小日常》主應用程式控制器 (UI / 路由 / 互動彈窗 / 總評與手冊原文檢視)
 */

import { SCENARIOS } from '../data/scenarios.js';
import { SKILLS, SKILL_CATEGORIES, TIER_INFO, checkSkillAccess } from '../data/skills.js';
import { MANUAL_EXCERPTS } from '../data/manual_excerpts.js';
import { GameEngine } from '../engine/gameEngine.js';
import { SceneRenderer } from '../engine/renderer.js';
import { soundManager } from '../engine/sound.js';

const STORAGE_KEY = 'ems_daily_progress_v1';
const LOG_SORT_STORAGE_KEY = 'ems_daily_log_sort_v1';
const PHASE_LABELS = {
  scene_safety: 'G2 現場安全評估',
  scene_care: '現場救護處置',
  ambulance: 'G6 車內照護',
  hospital: 'G7 急診交接',
  finished: '任務完成',
};
const LOG_TYPE_LABELS = {
  dispatch: '派遣',
  hint: '安全提醒',
  phase: '階段推進',
  finding: '臨床線索',
  warning: '警示',
  action: '處置',
};

const appState = {
  teamTiers: ['EMT-P', 'EMT-2'],
  filterCategory: 'all',
  activeSkillCategory: 'all',
  currentScenario: null,
  engine: null,
  renderer: null,
  progress: loadProgress(),
  logSortOrder: loadLogSortOrder(),
  logFilter: 'all',
  mobileActiveTab: 'command',
  mobileStageCollapsed: false,
  mobileSeenLogCount: 0,
  mobileToastTimer: null,
};

function isMobileViewport() {
  return window.matchMedia('(max-width: 680px)').matches;
}

function hideMobileToast() {
  if (appState.mobileToastTimer) {
    clearTimeout(appState.mobileToastTimer);
    appState.mobileToastTimer = null;
  }
  const toast = document.getElementById('mobile-toast');
  if (toast) toast.classList.add('hidden');
}

function showMobileToast(text, type = 'info') {
  if (!isMobileViewport() || !text) return;
  const toast = document.getElementById('mobile-toast');
  if (!toast) return;

  if (appState.mobileToastTimer) {
    clearTimeout(appState.mobileToastTimer);
  }
  const cleanText = String(text).replace(/\s+/g, ' ').trim();
  const displayText = cleanText.length > 68 ? `${cleanText.slice(0, 67)}…` : cleanText;
  toast.className = `mobile-toast toast-${type}`;
  toast.innerHTML = `<span></span><span class="mobile-toast-hint">看紀錄</span>`;
  toast.firstElementChild.textContent = displayText;
  toast.classList.remove('hidden');

  appState.mobileToastTimer = setTimeout(() => {
    toast.classList.add('hidden');
    appState.mobileToastTimer = null;
  }, 3200);
}

function setMobileTab(tab) {
  const nextTab = tab === 'log' ? 'log' : 'command';
  appState.mobileActiveTab = nextTab;

  const ws = document.getElementById('game-workspace');
  if (ws) ws.dataset.mobileTab = nextTab;

  const btnCmd = document.getElementById('btn-mobile-tab-command');
  const btnLog = document.getElementById('btn-mobile-tab-log');
  if (btnCmd) {
    btnCmd.classList.toggle('active', nextTab === 'command');
    btnCmd.setAttribute('aria-selected', nextTab === 'command' ? 'true' : 'false');
  }
  if (btnLog) {
    btnLog.classList.toggle('active', nextTab === 'log');
    btnLog.setAttribute('aria-selected', nextTab === 'log' ? 'true' : 'false');
  }

  if (nextTab === 'log') {
    appState.mobileSeenLogCount = appState.engine?.state?.logs?.length || 0;
    const badge = document.getElementById('mobile-log-badge');
    if (badge) badge.classList.add('hidden');
    hideMobileToast();
    const logPanel = document.querySelector('#view-game .log-panel');
    if (logPanel) logPanel.scrollTop = 0;
  }
}

function setMobileStageCollapsed(collapsed) {
  appState.mobileStageCollapsed = Boolean(collapsed);
  const stage = document.querySelector('#view-game .stage-wrapper');
  const btn = document.getElementById('btn-toggle-stage');
  if (stage) stage.classList.toggle('is-collapsed', appState.mobileStageCollapsed);
  if (btn) {
    btn.textContent = appState.mobileStageCollapsed ? '🎬 展開' : '🎬 收合';
    btn.setAttribute('aria-expanded', appState.mobileStageCollapsed ? 'false' : 'true');
  }
  if (!appState.mobileStageCollapsed) {
    requestAnimationFrame(() => appState.renderer?._resize());
  }
}

function syncMobileGameUI(st) {
  st.team.forEach((emt, idx) => {
    const mBtn = document.getElementById(`mobile-emt-${idx}`);
    if (!mBtn) return;
    const shortTier = emt.tier.replace('EMT-', '');
    mBtn.className = `mobile-emt-btn ${st.activeEmtIndex === idx ? 'active' : ''} ${emt.acted ? 'acted' : ''}`;
    mBtn.innerHTML = `
      <span>${emt.label} (${shortTier})</span>
      <span class="mobile-emt-status">${emt.acted ? '✓ 已行動' : '● 待命中'}</span>
    `;
  });

  const mEndBtn = document.getElementById('mobile-end-turn');
  if (mEndBtn) {
    mEndBtn.textContent = `⏭️ 結束 R${st.turn}`;
  }

  const badge = document.getElementById('mobile-log-badge');
  if (badge) {
    if (appState.mobileActiveTab === 'log') {
      appState.mobileSeenLogCount = st.logs.length;
      badge.classList.add('hidden');
    } else {
      const unread = Math.max(0, st.logs.length - appState.mobileSeenLogCount);
      if (unread > 0) {
        badge.textContent = unread > 9 ? '9+' : String(unread);
        badge.classList.remove('hidden');
      } else {
        badge.classList.add('hidden');
      }
    }
  }
}

function loadLogSortOrder() {
  try {
    return localStorage.getItem(LOG_SORT_STORAGE_KEY) === 'asc' ? 'asc' : 'desc';
  } catch {
    return 'desc';
  }
}

function saveLogSortOrder(order) {
  try {
    localStorage.setItem(LOG_SORT_STORAGE_KEY, order);
  } catch {
    // ignore storage quota errors
  }
}

function formatElapsedTime(sec) {
  const safe = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function sortByTime(items, order = 'desc') {
  const list = [...(items || [])];
  list.sort((a, b) => {
    const seqDiff = (a.seq || 0) - (b.seq || 0);
    return order === 'asc' ? seqDiff : -seqDiff;
  });
  return list;
}

function syncLogSortButtons() {
  const isDesc = appState.logSortOrder !== 'asc';
  const btnDesc = document.getElementById('btn-log-sort-desc');
  const btnAsc = document.getElementById('btn-log-sort-asc');
  if (btnDesc) {
    btnDesc.classList.toggle('active', isDesc);
    btnDesc.setAttribute('aria-pressed', isDesc ? 'true' : 'false');
  }
  if (btnAsc) {
    btnAsc.classList.toggle('active', !isDesc);
    btnAsc.setAttribute('aria-pressed', !isDesc ? 'true' : 'false');
  }
}

function setLogSortOrder(order) {
  const nextOrder = order === 'asc' ? 'asc' : 'desc';
  appState.logSortOrder = nextOrder;
  saveLogSortOrder(nextOrder);
  syncLogSortButtons();
  if (appState.engine) {
    renderLogPanel(appState.engine.state, appState.engine.getSelectedPatient(), true);
  }
}

function loadProgress() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

function saveProgress(scenarioId, score, stars) {
  const prev = appState.progress[scenarioId] || { bestScore: 0, bestStars: 0 };
  appState.progress[scenarioId] = {
    bestScore: Math.max(prev.bestScore, score),
    bestStars: Math.max(prev.bestStars, stars),
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(appState.progress));
  } catch {
    // ignore storage quota errors
  }
}

function syncAudioUI() {
  const muted = soundManager.isMuted();
  const volPct = Math.round(soundManager.getVolume() * 100);
  const monOn = soundManager.isMonitorEnabled();

  document.querySelectorAll('.btn-audio-settings').forEach((btn) => {
    btn.textContent = muted || volPct === 0 ? '🔇 靜音' : '🔊 音效';
    btn.classList.toggle('is-muted', muted || volPct === 0);
  });

  const muteBtn = document.getElementById('btn-audio-mute');
  if (muteBtn) {
    muteBtn.textContent = muted ? '🔇 已靜音' : '🔊 開啟中';
    muteBtn.classList.toggle('is-on', !muted);
    muteBtn.setAttribute('aria-pressed', muted ? 'true' : 'false');
  }

  const slider = document.getElementById('audio-volume-slider');
  const valEl = document.getElementById('audio-volume-val');
  if (slider) slider.value = String(volPct);
  if (valEl) valEl.textContent = `${volPct}%`;

  const monBtn = document.getElementById('btn-audio-monitor');
  if (monBtn) {
    monBtn.textContent = monOn ? '開啟' : '關閉';
    monBtn.classList.toggle('is-on', monOn);
    monBtn.setAttribute('aria-pressed', monOn ? 'true' : 'false');
  }
}

function closeAudioPopover() {
  const pop = document.getElementById('audio-popover');
  if (!pop || pop.classList.contains('hidden')) return;
  pop.classList.add('hidden');
  document.querySelectorAll('.btn-audio-settings').forEach((btn) => {
    btn.setAttribute('aria-expanded', 'false');
  });
}

function toggleAudioPopover(anchorBtn) {
  const pop = document.getElementById('audio-popover');
  if (!pop) return;
  const isOpen = !pop.classList.contains('hidden');
  if (isOpen) {
    closeAudioPopover();
    return;
  }
  syncAudioUI();
  pop.classList.remove('hidden');
  anchorBtn.setAttribute('aria-expanded', 'true');

  // 依據觸發按鈕動態定位並避免超出螢幕邊界
  const rect = anchorBtn.getBoundingClientRect();
  const popW = pop.offsetWidth || 286;
  const popH = pop.offsetHeight || 190;
  let left = rect.right - popW;
  if (left < 12) left = 12;
  if (left + popW > window.innerWidth - 12) left = window.innerWidth - popW - 12;
  let top = rect.bottom + 8;
  if (top + popH > window.innerHeight - 12) {
    top = Math.max(12, rect.top - popH - 8);
  }
  pop.style.left = `${Math.round(left)}px`;
  pop.style.right = 'auto';
  pop.style.top = `${Math.round(top)}px`;
}

// ==================== 畫面切換 ====================
function showView(viewId) {
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('view-active'));
  const target = document.getElementById(viewId);
  if (target) target.classList.add('view-active');
  document.body.classList.toggle('in-game-view', viewId === 'view-game');
  if (viewId !== 'view-game') hideMobileToast();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

// ==================== 彈窗控制 ====================
function openModal(title, htmlContent) {
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-body').innerHTML = htmlContent;
  document.getElementById('modal-backdrop').classList.remove('hidden');
}

function closeModal() {
  document.getElementById('modal-backdrop').classList.add('hidden');
}

function showTierEncyclopedia() {
  const sourceNote = `
    <p class="muted-text" style="margin-bottom:12px;">
      <strong>法源依據：</strong>衛生福利部《救護技術員管理辦法》（113年5月15日修正發布、114年1月1日施行）第 13–15 條，並結合《臺北市政府緊急救護技術員到院前緊急救護作業程序手冊（115年4月第六版）》預立醫療流程與附錄 VII。
    </p>`;
  const html =
    sourceNote +
    Object.values(TIER_INFO)
      .map(
        (t) => `
      <div class="finding-box" style="border-left-color:${t.badgeColor}; margin-bottom:10px;">
        <strong>${t.code} — ${t.name}</strong>
        <p style="margin-top:4px; font-size:0.86rem;">${t.desc}</p>
      </div>`
      )
      .join('');
  openModal('🎖️ EMT 分級操作權限百科（依救護技術員管理辦法）', html);
}

function showManualLibrary() {
  const keys = Object.keys(MANUAL_EXCERPTS);
  const html = `
    <p class="muted-text" style="margin-bottom:10px;">點擊下方代碼瀏覽《臺北市政府緊急救護技術員到院前緊急救護作業程序手冊（115年第六版）》原文摘錄：</p>
    <div id="lib-tabs" class="manual-tabs">
      ${keys.map((k, i) => `<button class="manual-tab ${i === 0 ? 'active' : ''}" data-code="${k}">${MANUAL_EXCERPTS[k].code}</button>`).join('')}
    </div>
    <div id="lib-doc"></div>
  `;
  openModal('📖 作業程序手冊原文速查', html);
  const renderDoc = (code) => {
    document.getElementById('lib-doc').innerHTML = renderManualDocHtml(code);
  };
  renderDoc(keys[0]);
  document.querySelectorAll('#lib-tabs .manual-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#lib-tabs .manual-tab').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      renderDoc(btn.dataset.code);
    });
  });
}

function renderManualDocHtml(code) {
  const doc = MANUAL_EXCERPTS[code];
  if (!doc) return '<p>查無手冊條文。</p>';
  return `
    <div class="manual-doc">
      <div class="manual-doc-title">
        <strong>${doc.title}</strong>
        <span class="meta-chip">手冊原頁：${doc.pages}</span>
      </div>
      <div class="manual-block">
        <h4>【程序】</h4>
        <ul>${doc.procedure.map((line) => `<li>${line}</li>`).join('')}</ul>
      </div>
      <div class="manual-block">
        <h4>【要旨】</h4>
        <ul>${doc.principles.map((line) => `<li>${line}</li>`).join('')}</ul>
      </div>
      <div class="manual-block">
        <h4>【註解】</h4>
        <ul>${doc.notes.map((line) => `<li>${line}</li>`).join('')}</ul>
      </div>
    </div>
  `;
}

// ==================== 選關與隊伍編組 ====================
function renderTeamSetup() {
  document.querySelectorAll('.tier-btn-group').forEach((group) => {
    const slot = Number(group.dataset.slot);
    group.querySelectorAll('.tier-btn').forEach((btn) => {
      btn.classList.toggle('active', appState.teamTiers[slot] === btn.dataset.tier);
    });
  });
  const hasP = appState.teamTiers.includes('EMT-P');
  const has2 = appState.teamTiers.includes('EMT-2');
  const summary = hasP
    ? '⚡ ALS 高級救護編組（解鎖第 15 條與附錄 VII 藥物／插管／針刺減壓／O1）'
    : has2
      ? '💧 BLS 中級救護編組（解鎖第 14 條周邊 IV／SGA／協助 NTG／EtCO2）'
      : '🛡️ BLS 初級救護編組（第 13 條 20 項：評估／止血帶／口鼻咽／血糖／EKG／CPR+AED+M-CPR）';
  document.getElementById('team-tier-summary').textContent = summary;
}

function renderScenarioGrid() {
  const container = document.getElementById('scenario-grid');
  const filtered =
    appState.filterCategory === 'all'
      ? SCENARIOS
      : SCENARIOS.filter((s) => s.category === appState.filterCategory);

  container.innerHTML = filtered
    .map((s) => {
      const prog = appState.progress[s.id];
      const starsStr = prog ? '★'.repeat(prog.bestStars) + '☆'.repeat(3 - prog.bestStars) : '尚未挑戰';
      const badgeClass =
        s.category === 'medical' ? 'badge-medical' : s.category === 'trauma' ? 'badge-trauma' : 'badge-special';
      return `
        <article class="scenario-card">
          <div class="scenario-card-top">
            <span class="badge ${badgeClass}">${s.id}・${s.categoryLabel}</span>
            <span style="font-size:0.84rem; color:#d97706; font-weight:800;">${starsStr}</span>
          </div>
          <h3>${s.title}</h3>
          <div class="scenario-sub">${s.subtitle}</div>
          <p class="scenario-desc">${s.dispatchText}</p>
          <div class="scenario-meta">
            <span class="meta-chip">👤 ${s.patientCountLabel}</span>
            <span class="meta-chip">🎖️ 推薦：${s.recommendedTeam.join(' + ')}</span>
          </div>
          <div class="scenario-actions">
            <button class="btn btn-sm btn-outline btn-use-rec" data-id="${s.id}">套用推薦編組</button>
            <button class="btn btn-sm btn-primary btn-launch" data-id="${s.id}">🚑 出發</button>
          </div>
        </article>
      `;
    })
    .join('');

  container.querySelectorAll('.btn-use-rec').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sc = SCENARIOS.find((x) => x.id === btn.dataset.id);
      if (sc) {
        appState.teamTiers = [...sc.recommendedTeam];
        renderTeamSetup();
      }
    });
  });

  container.querySelectorAll('.btn-launch').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sc = SCENARIOS.find((x) => x.id === btn.dataset.id);
      if (sc) startScenario(sc);
    });
  });
}

// ==================== 遊戲進行流程 ====================
function startScenario(scenario) {
  closeAudioPopover();
  soundManager.stopDispatchBell();
  soundManager.play('dispatch');

  appState.currentScenario = scenario;
  appState.activeSkillCategory = 'all';
  appState.logFilter = 'all';
  appState.engine = new GameEngine(scenario, appState.teamTiers);
  appState.mobileSeenLogCount = appState.engine.state.logs.length;

  showView('view-game');
  setMobileTab('command');
  setMobileStageCollapsed(false);
  hideMobileToast();

  const canvas = document.getElementById('game-canvas');
  if (appState.renderer) appState.renderer.stop();
  appState.renderer = new SceneRenderer(
    canvas,
    (patientId) => {
      soundManager.play('click');
      appState.engine.selectPatient(patientId);
      renderGameUI();
    },
    (emtIndex) => {
      soundManager.play('click');
      appState.engine.selectEmt(emtIndex);
      renderGameUI();
    }
  );
  appState.renderer.setState(appState.engine.state);
  appState.renderer.start();

  renderGameUI();
}

function renderGameUI() {
  const engine = appState.engine;
  if (!engine) return;
  const st = engine.state;
  appState.renderer.setState(st);

  // Header
  const badge = document.getElementById('hud-scenario-badge');
  badge.textContent = `${st.scenario.id} ${st.scenario.categoryLabel}`;
  badge.className = `badge ${st.scenario.category === 'medical' ? 'badge-medical' : st.scenario.category === 'trauma' ? 'badge-trauma' : 'badge-special'}`;
  document.getElementById('hud-scenario-title').textContent = st.scenario.title;
  document.getElementById('hud-turn-info').textContent = `第 ${st.turn} 回合`;
  document.getElementById('hud-online-md').classList.toggle('hidden', !st.flags.onlineMDApproved);

  // 患者生理監測卡片
  renderPatientStrip(st);

  // EMT 分頁按鈕
  st.team.forEach((emt, idx) => {
    const tab = document.getElementById(`tab-emt-${idx}`);
    tab.className = `emt-tab ${st.activeEmtIndex === idx ? 'active' : ''} ${emt.acted ? 'acted' : ''}`;
    tab.innerHTML = `
      <span>${emt.label} (${emt.tier})</span>
      <span style="font-size:0.76rem;">${emt.acted ? '✓ 已行動' : '● 待命中'}</span>
    `;
  });

  // 特殊推進按鈕（G7 到院交接題 或 S-02 檢傷完成結算）
  const specialBar = document.getElementById('special-action-bar');
  if (st.phase === 'hospital') {
    specialBar.classList.remove('hidden');
    specialBar.innerHTML = `
      <strong>🏥 已抵達急診檢傷站！請完成【G7 ISBAR 傷病患交接】以結算總評。</strong>
      <button id="btn-open-handover" class="btn btn-sm btn-primary">開始急診交接</button>
    `;
    document.getElementById('btn-open-handover').addEventListener('click', openHandoverModal);
  } else if (st.scenario.isTriageScenario && st.phase === 'scene_care') {
    const taggedCount = st.patients.filter((p) => p.triageAssigned).length;
    specialBar.classList.remove('hidden');
    specialBar.innerHTML = `
      <span>🏷️ 檢傷進度：<strong>${taggedCount} / ${st.patients.length}</strong> 名傷患已掛牌${st.flags.methaneReported ? '・✅ METHANE 已通報' : '・⚠️ 尚未 METHANE 通報'}</span>
      <button id="btn-finish-triage" class="btn btn-sm btn-success" ${taggedCount < st.patients.length ? 'disabled' : ''}>完成檢傷並檢視總評</button>
    `;
    document.getElementById('btn-finish-triage').addEventListener('click', () => {
      engine.finishTriageScenario();
      showSummaryView();
    });
  } else {
    specialBar.classList.add('hidden');
  }

  // 技能分類與卡片
  renderSkillPanel(st);

  // 臨床線索與日誌
  const selPatient = engine.getSelectedPatient();
  soundManager.updateVitalsMonitor(selPatient, st.phase);
  soundManager.updateSceneAlarm(st);
  renderLogPanel(st, selPatient);

  syncMobileGameUI(st);
}

function renderLogPanel(st, selPatient, adjustScroll = false) {
  syncLogSortButtons();
  const order = appState.logSortOrder;
  const logs = st.logs || [];
  const multiPatient = (st.patients?.length || 0) > 1;
  const findingLogs = logs.filter((l) => l.type === 'finding');
  const keyStatusLogs = logs.filter((l) => l.type === 'dispatch' || l.type === 'hint' || l.type === 'phase' || l.type === 'warning');

  // 目前狀態列
  const statusBar = document.getElementById('log-status-bar');
  if (statusBar) {
    const phaseLabel = PHASE_LABELS[st.phase] || st.phase;
    const patientLabel = selPatient ? selPatient.name : '尚無傷患';
    statusBar.innerHTML = `
      <span class="log-phase-pill">📍 ${phaseLabel}</span>
      <span class="log-status-meta">目標：<strong>${patientLabel}</strong>・線索 ${findingLogs.length}・共 ${logs.length} 筆</span>
    `;
  }

  // 分類篩選列
  const filterBar = document.getElementById('log-filter-bar');
  if (filterBar) {
    const filters = [
      { id: 'all', label: `全部 (${logs.length})` },
      { id: 'finding', label: `🔍 臨床線索 (${findingLogs.length})` },
      { id: 'status', label: `⚡ 狀態與警示 (${keyStatusLogs.length})` },
    ];
    filterBar.innerHTML = filters
      .map(
        (f) =>
          `<button class="log-filter-btn ${appState.logFilter === f.id ? 'active' : ''}" type="button" role="tab" aria-selected="${appState.logFilter === f.id ? 'true' : 'false'}" data-filter="${f.id}">${f.label}</button>`
      )
      .join('');
    filterBar.querySelectorAll('.log-filter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        soundManager.play('click');
        appState.logFilter = btn.dataset.filter;
        renderLogPanel(st, selPatient, true);
      });
    });
  }

  // 統一時間軸：派遣、安全提醒、階段推進、臨床線索、警示與處置全部依時間排序
  const logEl = document.getElementById('action-log');
  if (logEl) {
    const filteredLogs =
      appState.logFilter === 'finding'
        ? findingLogs
        : appState.logFilter === 'status'
          ? keyStatusLogs
          : logs;
    const latestLogSeq = logs.length ? logs[logs.length - 1].seq : null;
    const sortedLogs = sortByTime(filteredLogs, order);

    if (!sortedLogs.length) {
      logEl.innerHTML = '<p class="muted-text" style="padding:8px 4px; font-size:0.8rem;">此分類目前尚無紀錄。</p>';
    } else {
      logEl.innerHTML = sortedLogs
        .map((l) => {
          const isLatest = l.seq === latestLogSeq;
          const timeLabel = `${formatElapsedTime(l.elapsedSec)}・R${l.turn || 1}`;
          const typeLabel = LOG_TYPE_LABELS[l.type] || '紀錄';
          const patientSuffix = multiPatient && l.patientName ? `・${l.patientName}` : '';
          return `
            <div class="log-entry log-${l.type}${isLatest ? ' is-latest' : ''}">
              <div class="log-entry-meta">
                <span class="log-time-chip">${timeLabel}</span>
                <span class="log-type-tag tag-${l.type}">${typeLabel}${patientSuffix}</span>
                ${isLatest ? '<span class="latest-tag">最新</span>' : ''}
              </div>
              <div class="log-text">${l.text}</div>
            </div>
          `;
        })
        .join('');
    }

    if (adjustScroll) {
      logEl.scrollTop = order === 'asc' ? logEl.scrollHeight : 0;
    }
  }
}

function renderPatientStrip(st) {
  const strip = document.getElementById('patient-strip');
  const triageText = { red: '🔴 重傷(紅)', yellow: '🟡 中傷(黃)', green: '🟢 輕傷(綠)', black: '⚫ 瀕死(黑)' };

  strip.innerHTML = st.patients
    .map((p) => {
      const v = p.vitals;
      const isSel = p.id === st.selectedPatientId;
      const bpDanger = v.sbp > 0 && v.sbp < 90;
      const spo2Danger = v.spo2 > 0 && v.spo2 < 90;
      const hrDanger = v.hr === 0 || v.hr >= 120 || v.hr < 50;
      return `
        <div class="patient-card ${isSel ? 'selected' : ''}" data-pid="${p.id}">
          <div class="patient-card-head">
            <span class="patient-name">${p.isChild ? '🧒' : '🧑'} ${p.name} (${p.age}歲${p.gender})</span>
            <span class="meta-chip">${p.triageAssigned ? triageText[p.triageAssigned] : v.consciousness}</span>
          </div>
          <div class="vitals-grid">
            <div class="vital-item ${hrDanger ? 'vital-danger' : ''}">心率 HR<strong>${v.hr} /分</strong></div>
            <div class="vital-item ${bpDanger ? 'vital-danger' : ''}">血壓 BP<strong>${v.sbp}/${v.dbp}</strong></div>
            <div class="vital-item ${spo2Danger ? 'vital-danger' : ''}">血氧 SpO2<strong>${v.spo2}%</strong></div>
            <div class="vital-item">呼吸 RR<strong>${v.rr} /分</strong></div>
            <div class="vital-item">昏迷 GCS<strong>${v.gcs}</strong></div>
            <div class="vital-item">心律<strong>${v.rhythm || 'NSR'}</strong></div>
          </div>
        </div>
      `;
    })
    .join('');

  strip.querySelectorAll('.patient-card').forEach((card) => {
    card.addEventListener('click', () => {
      appState.engine.selectPatient(card.dataset.pid);
      renderGameUI();
    });
  });
}

function renderSkillPanel(st) {
  const activeEmt = st.team[st.activeEmtIndex];
  const allowedIds = st.scenario.availableSkills.filter((id) => {
    const sk = SKILLS[id];
    return sk && sk.allowedPhases.includes(st.phase);
  });

  // 分類頁籤
  const usedCats = new Set(allowedIds.map((id) => SKILLS[id].category));
  const catTabsEl = document.getElementById('skill-category-tabs');
  const catsToShow = [{ id: 'all', name: '全部可用', icon: '✨' }, ...SKILL_CATEGORIES.filter((c) => usedCats.has(c.id))];
  if (appState.activeSkillCategory !== 'all' && !usedCats.has(appState.activeSkillCategory)) {
    appState.activeSkillCategory = 'all';
  }

  catTabsEl.innerHTML = catsToShow
    .map(
      (c) =>
        `<button class="skill-cat-tab ${appState.activeSkillCategory === c.id ? 'active' : ''}" data-cat="${c.id}">${c.icon} ${c.name}</button>`
    )
    .join('');

  catTabsEl.querySelectorAll('.skill-cat-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.activeSkillCategory = btn.dataset.cat;
      renderSkillPanel(st);
    });
  });

  // 技能卡片
  const visibleIds =
    appState.activeSkillCategory === 'all'
      ? allowedIds
      : allowedIds.filter((id) => SKILLS[id].category === appState.activeSkillCategory);

  const gridEl = document.getElementById('skill-grid');
  if (!visibleIds.length) {
    gridEl.innerHTML = '<p class="muted-text">目前階段請透過上方按鈕完成交接或結束回合。</p>';
    return;
  }

  gridEl.innerHTML = visibleIds
    .map((id) => {
      const sk = SKILLS[id];
      const access = checkSkillAccess(id, activeEmt.tier, st.flags.onlineMDApproved);
      const tierCls = sk.minTier === 'EMT-P' ? 'tier-mini-p' : sk.minTier === 'EMT-2' ? 'tier-mini-2' : 'tier-mini-1';
      return `
        <button class="skill-card ${!access.allowed ? 'skill-locked' : ''}" data-skill="${sk.id}">
          <div class="skill-card-head">
            <span class="skill-name">${sk.icon} ${sk.name}</span>
            <span class="tier-mini ${tierCls}">${sk.minTier}${sk.requiresOnlineMD ? '*' : ''}</span>
          </div>
          <span class="skill-desc">${sk.shortDesc}</span>
          ${!access.allowed ? `<span class="lock-note">${access.lockedByOnlineMD ? '📞 需先申請 O1 線上指導' : `🔒 限 ${sk.minTier} 以上`}</span>` : ''}
        </button>
      `;
    })
    .join('');

  gridEl.querySelectorAll('.skill-card').forEach((btn) => {
    btn.addEventListener('click', () => handleSkillClick(btn.dataset.skill));
  });
}

function handleSkillClick(skillId) {
  const engine = appState.engine;
  const st = engine.state;
  const emtIdx = st.activeEmtIndex;
  const targetIdx = Math.max(0, st.patients.findIndex((p) => p.id === st.selectedPatientId));
  const prevPhase = st.phase;

  const res = engine.performAction(skillId);
  if (res.openModal === 'triage') {
    soundManager.play('click');
    openTriageModal(res.targetPatient, skillId, emtIdx, targetIdx);
    return;
  }

  if (!res.ok) {
    soundManager.play('locked');
    renderGameUI();
    showMobileToast(res.message || '目前無法執行此項目', 'warning');
    return;
  }

  soundManager.playSkillAction(skillId, res);

  if (res.bubbleText) {
    appState.renderer.triggerActionEffect(emtIdx, targetIdx, res.bubbleText, res.color);
  }
  if (st.phase === 'hospital' && prevPhase !== 'hospital') {
    setMobileTab('command');
  }
  renderGameUI();

  const latestLog = engine.getLatestLog();
  const toastType = res.deteriorated || latestLog?.type === 'warning'
    ? 'warning'
    : res.phaseChanged || latestLog?.type === 'phase'
      ? 'phase'
      : 'info';
  showMobileToast(latestLog?.text || res.message || res.bubbleText, toastType);
}

function openTriageModal(patient, skillId, emtIdx, targetIdx) {
  const html = `
    <p><strong>目標傷患：</strong>${patient.name}（${patient.age}歲・${patient.isChild ? '兒童 <8歲，適用 JumpSTART' : '成人，適用 START'}）</p>
    <div class="finding-box" style="margin-top:10px;">
      <strong>現場快速評估發現：</strong><br/>${patient.triageClue}
    </div>
    <p style="margin-top:10px; font-weight:700;">請依據臺北市手冊附錄 IV 流程圖，為此傷患掛上檢傷色牌：</p>
    <div class="triage-btn-grid">
      <button class="btn" style="background:#E63946; color:#fff;" data-color="red">🔴 重傷（紅色）</button>
      <button class="btn" style="background:#F4B400; color:#1E293B;" data-color="yellow">🟡 中傷（黃色）</button>
      <button class="btn" style="background:#2A9D8F; color:#fff;" data-color="green">🟢 輕傷（綠色）</button>
      <button class="btn" style="background:#1E293B; color:#fff;" data-color="black">⚫ 瀕死（黑色）</button>
    </div>
  `;
  openModal(`🏷️ START / JumpSTART 檢傷分類：${patient.name}`, html);

  document.querySelectorAll('.triage-btn-grid button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const color = btn.dataset.color;
      closeModal();
      const res = appState.engine.performAction(skillId, { triageColor: color });
      if (res.ok) {
        soundManager.play(res.triageCorrect ? 'triage_ok' : 'triage_warn');
        appState.renderer.triggerActionEffect(emtIdx, targetIdx, `🏷️ 已掛牌`, res.color);
      }
      renderGameUI();
      if (res.ok) {
        const latestLog = appState.engine.getLatestLog();
        showMobileToast(
          latestLog?.text || (res.triageCorrect ? '✅ 檢傷掛牌完成' : '⚠️ 已完成掛牌'),
          res.triageCorrect ? 'phase' : 'warning'
        );
      }
    });
  });
}

function openHandoverModal() {
  const q = appState.engine.scenario.handoverQuestion;
  if (!q) {
    showSummaryView();
    return;
  }
  const html = `
    <p style="font-weight:700; margin-bottom:12px;">${q.prompt}</p>
    <div>
      ${q.options
        .map((opt, idx) => `<button class="handover-opt" data-idx="${idx}">${idx + 1}. ${opt.text}</button>`)
        .join('')}
    </div>
  `;
  openModal('🏥 G7 到院傷病患 ISBAR 交接考核', html);

  document.querySelectorAll('.handover-opt').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.engine.submitHandoverAnswer(Number(btn.dataset.idx));
      closeModal();
      showSummaryView();
    });
  });
}

// ==================== 任務總評與手冊原文對照畫面 ====================
function showSummaryView() {
  if (appState.renderer) appState.renderer.stop();
  soundManager.stopVitalsMonitor();
  soundManager.stopSceneAlarm();
  soundManager.play('complete');
  const summary = appState.engine.buildSummary();
  saveProgress(appState.currentScenario.id, summary.score, summary.stars);

  const starsHtml = '★'.repeat(summary.stars) + '☆'.repeat(3 - summary.stars);
  const warningsHtml = summary.warnings.length
    ? `
      <div class="summary-section" style="border-color:#fda4af; background:#fff1f2;">
        <h3>⚠️ 勤務安全與臨床禁忌提醒</h3>
        <ul style="padding-left:20px; font-size:0.88rem; color:#9f1239;">
          ${summary.warnings.map((w) => `<li>${w}</li>`).join('')}
        </ul>
      </div>`
    : '';

  const triageHtml = summary.triageResults
    ? `
      <div class="summary-section">
        <h3>🏷️ START / JumpSTART 檢傷核對明細</h3>
        <div class="eval-list">
          ${summary.triageResults
            .map(
              (r) => `
              <div class="eval-row ${r.correct ? 'pass' : 'fail'}">
                <div>
                  <strong>${r.correct ? '✅' : '❌'} ${r.name}</strong>
                  <div class="muted-text">${r.clue}</div>
                </div>
                <span class="meta-chip">判定：${r.assigned || '未掛'} / 正解：${r.expected}</span>
              </div>`
            )
            .join('')}
        </div>
      </div>`
    : '';

  const timelineLogs = summary.logs || [];
  const findingLogCount = timelineLogs.filter((l) => l.type === 'finding').length;
  const milestoneCount = timelineLogs.filter(
    (l) => l.type === 'dispatch' || l.type === 'hint' || l.type === 'phase' || l.type === 'warning'
  ).length;

  const container = document.getElementById('summary-content');
  container.innerHTML = `
    <div class="summary-hero">
      <span class="pill-tag">${appState.currentScenario.id}・${appState.currentScenario.title}</span>
      <div class="summary-stars" style="color:#f4b400;">${starsHtml}</div>
      <div class="summary-score">${summary.score} 分</div>
      <p class="muted-text" style="margin-top:6px;">
        出勤編組：主手 ${summary.team[0].tier} ＋ 副手 ${summary.team[1].tier}（最高分級：${summary.maxTier}）・耗時 ${summary.turns} 回合（${formatElapsedTime(summary.elapsedSec)}）
      </p>
    </div>

    ${warningsHtml}

    <div class="summary-section">
      <h3>✅ 作業程序與分級操作評核</h3>
      <div class="eval-list">
        ${summary.evaluation
          .map((item) => {
            if (!item.applicable) {
              return `<div class="eval-row na"><span>ℹ️ ${item.label}</span><span>本次編組無 ${item.minTier}（不扣分）</span></div>`;
            }
            return `<div class="eval-row ${item.passed ? 'pass' : 'fail'}"><span>${item.passed ? '✅' : '❌'} ${item.label}</span><strong>${item.passed ? `+${item.points} 分` : '待加強'}</strong></div>`;
          })
          .join('')}
      </div>
    </div>

    ${triageHtml}

    <div class="summary-section">
      <div class="summary-timeline-head">
        <h3>🕒 完整勤務時間軸回顧 <span class="meta-chip">共 ${timelineLogs.length} 筆紀錄</span></h3>
        <div class="log-sort-group" role="group" aria-label="總評時間軸排序">
          <button id="btn-summary-sort-asc" class="log-sort-btn active" type="button" data-sort="asc" aria-pressed="true">⬆ 時間軸（起→訖）</button>
          <button id="btn-summary-sort-desc" class="log-sort-btn" type="button" data-sort="desc" aria-pressed="false">⬇ 最新優先</button>
        </div>
      </div>
      <div id="summary-timeline-filters" class="summary-timeline-filters" role="tablist" aria-label="時間軸篩選">
        <button class="timeline-filter-btn active" type="button" data-filter="all">全部事件 (${timelineLogs.length})</button>
        <button class="timeline-filter-btn" type="button" data-filter="findings">🔍 臨床線索 (${findingLogCount})</button>
        <button class="timeline-filter-btn" type="button" data-filter="milestones">⚡ 派遣・提醒・階段・警示 (${milestoneCount})</button>
      </div>
      <div id="summary-timeline-list" class="summary-timeline"></div>
    </div>

    <div class="summary-section">
      <h3>📖 臺北市政府到院前緊急救護作業程序手冊（115年第六版）原始內容參考</h3>
      <p class="muted-text" style="margin-bottom:10px;">點選以下標籤檢視本情境所依據之完整手冊「程序、要旨與註解」原文：</p>
      <div id="summary-manual-tabs" class="manual-tabs">
        ${summary.manualRefs
          .map(
            (code, i) =>
              `<button class="manual-tab ${i === 0 ? 'active' : ''}" data-code="${code}">${MANUAL_EXCERPTS[code]?.code || code}</button>`
          )
          .join('')}
      </div>
      <div id="summary-manual-doc">${renderManualDocHtml(summary.manualRefs[0])}</div>
    </div>
  `;

  let summarySortOrder = 'asc';
  let summaryFilter = 'all';

  const renderSummaryTimeline = () => {
    const listEl = document.getElementById('summary-timeline-list');
    if (!listEl) return;

    const filtered =
      summaryFilter === 'findings'
        ? timelineLogs.filter((l) => l.type === 'finding')
        : summaryFilter === 'milestones'
          ? timelineLogs.filter(
              (l) => l.type === 'dispatch' || l.type === 'hint' || l.type === 'phase' || l.type === 'warning'
            )
          : timelineLogs;

    const sorted = sortByTime(filtered, summarySortOrder);
    if (!sorted.length) {
      listEl.innerHTML = '<p class="muted-text" style="padding:10px 4px;">此分類目前無紀錄項目。</p>';
      return;
    }

    listEl.innerHTML = sorted
      .map((item) => {
        const timeLabel = `${formatElapsedTime(item.elapsedSec)}・R${item.turn || 1}`;
        const phaseText = item.phase ? PHASE_LABELS[item.phase] || item.phase : '';
        const baseLabel = LOG_TYPE_LABELS[item.type] || '事件';
        const badgeText = item.patientName ? `${baseLabel}・${item.patientName}` : baseLabel;
        return `
          <div class="timeline-item timeline-${item.type}">
            <span class="timeline-dot" aria-hidden="true"></span>
            <div class="timeline-card">
              <div class="timeline-meta">
                <span class="log-time-chip">${timeLabel}</span>
                ${phaseText ? `<span class="timeline-phase-tag">${phaseText}</span>` : ''}
                <span class="log-type-tag tag-${item.type}">${badgeText}</span>
              </div>
              <div class="timeline-text">${item.text}</div>
            </div>
          </div>
        `;
      })
      .join('');
  };

  const syncSummarySortUI = () => {
    const btnAsc = document.getElementById('btn-summary-sort-asc');
    const btnDesc = document.getElementById('btn-summary-sort-desc');
    if (btnAsc) {
      btnAsc.classList.toggle('active', summarySortOrder === 'asc');
      btnAsc.setAttribute('aria-pressed', summarySortOrder === 'asc' ? 'true' : 'false');
    }
    if (btnDesc) {
      btnDesc.classList.toggle('active', summarySortOrder === 'desc');
      btnDesc.setAttribute('aria-pressed', summarySortOrder === 'desc' ? 'true' : 'false');
    }
  };

  document.getElementById('btn-summary-sort-asc')?.addEventListener('click', () => {
    soundManager.play('click');
    summarySortOrder = 'asc';
    syncSummarySortUI();
    renderSummaryTimeline();
  });

  document.getElementById('btn-summary-sort-desc')?.addEventListener('click', () => {
    soundManager.play('click');
    summarySortOrder = 'desc';
    syncSummarySortUI();
    renderSummaryTimeline();
  });

  container.querySelectorAll('#summary-timeline-filters .timeline-filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      soundManager.play('click');
      container.querySelectorAll('#summary-timeline-filters .timeline-filter-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      summaryFilter = btn.dataset.filter;
      renderSummaryTimeline();
    });
  });

  renderSummaryTimeline();

  container.querySelectorAll('#summary-manual-tabs .manual-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      container.querySelectorAll('#summary-manual-tabs .manual-tab').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('summary-manual-doc').innerHTML = renderManualDocHtml(btn.dataset.code);
    });
  });

  showView('view-summary');
}

// ==================== 初始化事件綁定 ====================
function init() {
  syncAudioUI();
  syncLogSortButtons();
  document.getElementById('btn-log-sort-desc')?.addEventListener('click', () => {
    soundManager.play('click');
    setLogSortOrder('desc');
  });
  document.getElementById('btn-log-sort-asc')?.addEventListener('click', () => {
    soundManager.play('click');
    setLogSortOrder('asc');
  });
  document.querySelectorAll('.btn-audio-settings').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleAudioPopover(btn);
    });
  });

  document.getElementById('btn-audio-mute')?.addEventListener('click', () => {
    soundManager.toggleMute();
    syncAudioUI();
  });

  document.getElementById('audio-volume-slider')?.addEventListener('input', (e) => {
    soundManager.setVolume(Number(e.target.value) / 100);
    syncAudioUI();
  });
  document.getElementById('audio-volume-slider')?.addEventListener('change', () => {
    soundManager.play('click');
  });

  document.getElementById('btn-audio-monitor')?.addEventListener('click', () => {
    soundManager.toggleMonitor();
    soundManager.play('click');
    syncAudioUI();
  });

  document.addEventListener('click', (e) => {
    const pop = document.getElementById('audio-popover');
    if (!pop || pop.classList.contains('hidden')) return;
    if (!pop.contains(e.target) && !e.target.closest('.btn-audio-settings')) {
      closeAudioPopover();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAudioPopover();
  });

  document.getElementById('btn-start-game').addEventListener('click', () => {
    closeAudioPopover();
    soundManager.playDispatchBell();
    renderTeamSetup();
    renderScenarioGrid();
    showView('view-select');
  });
  document.getElementById('btn-open-tiers').addEventListener('click', () => {
    soundManager.play('click');
    showTierEncyclopedia();
  });
  document.getElementById('btn-select-tiers').addEventListener('click', () => {
    soundManager.play('click');
    showTierEncyclopedia();
  });
  document.getElementById('btn-open-library').addEventListener('click', () => {
    soundManager.play('click');
    showManualLibrary();
  });
  document.getElementById('btn-back-title').addEventListener('click', () => {
    soundManager.stopDispatchBell();
    soundManager.play('click');
    showView('view-title');
  });

  // 雙 EMT 分級切換
  document.querySelectorAll('.tier-btn-group').forEach((group) => {
    const slot = Number(group.dataset.slot);
    group.querySelectorAll('.tier-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        appState.teamTiers[slot] = btn.dataset.tier;
        renderTeamSetup();
      });
    });
  });

  // 情境分類篩選（動態同步各分類題數）
  const categoryLabels = {
    all: `全部情境 (${SCENARIOS.length})`,
    medical: `內科 (${SCENARIOS.filter((s) => s.category === 'medical').length})`,
    trauma: `外科 (${SCENARIOS.filter((s) => s.category === 'trauma').length})`,
    special: `特殊 / 多人檢傷 (${SCENARIOS.filter((s) => s.category === 'special').length})`,
  };
  document.querySelectorAll('.filter-tab').forEach((tab) => {
    if (categoryLabels[tab.dataset.filter]) {
      tab.textContent = categoryLabels[tab.dataset.filter];
    }
    tab.addEventListener('click', () => {
      document.querySelectorAll('.filter-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      appState.filterCategory = tab.dataset.filter;
      renderScenarioGrid();
    });
  });

  // 遊戲內控制
  document.getElementById('btn-quit-game').addEventListener('click', () => {
    closeAudioPopover();
    soundManager.stopVitalsMonitor();
    soundManager.stopSceneAlarm();
    if (appState.renderer) appState.renderer.stop();
    renderScenarioGrid();
    showView('view-select');
  });

  const handleEndTurn = () => {
    if (!appState.engine) return;
    const turnRes = appState.engine.endTurn();
    soundManager.play(turnRes?.deteriorated ? 'alarm' : 'click');
    renderGameUI();
    const latestLog = appState.engine.getLatestLog();
    showMobileToast(
      latestLog?.text || `⏭️ 進入第 ${appState.engine.state.turn} 回合`,
      turnRes?.deteriorated ? 'warning' : 'info'
    );
  };

  document.getElementById('btn-end-turn').addEventListener('click', handleEndTurn);
  document.getElementById('mobile-end-turn')?.addEventListener('click', handleEndTurn);

  document.getElementById('tab-emt-0').addEventListener('click', () => {
    soundManager.play('click');
    appState.engine?.selectEmt(0);
    renderGameUI();
  });
  document.getElementById('tab-emt-1').addEventListener('click', () => {
    soundManager.play('click');
    appState.engine?.selectEmt(1);
    renderGameUI();
  });
  document.getElementById('mobile-emt-0')?.addEventListener('click', () => {
    soundManager.play('click');
    appState.engine?.selectEmt(0);
    renderGameUI();
  });
  document.getElementById('mobile-emt-1')?.addEventListener('click', () => {
    soundManager.play('click');
    appState.engine?.selectEmt(1);
    renderGameUI();
  });

  document.getElementById('btn-toggle-stage')?.addEventListener('click', () => {
    soundManager.play('click');
    setMobileStageCollapsed(!appState.mobileStageCollapsed);
  });

  document.querySelectorAll('.mobile-ws-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      soundManager.play('click');
      setMobileTab(btn.dataset.tab);
    });
  });

  document.getElementById('mobile-toast')?.addEventListener('click', () => {
    soundManager.play('click');
    setMobileTab('log');
  });

  // 總評畫面按鈕
  document.getElementById('btn-summary-select').addEventListener('click', () => {
    renderScenarioGrid();
    showView('view-select');
  });
  document.getElementById('btn-summary-retry').addEventListener('click', () => {
    if (appState.currentScenario) startScenario(appState.currentScenario);
  });

  // 彈窗關閉
  document.getElementById('modal-close').addEventListener('click', closeModal);
  document.getElementById('modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });
}

init();
