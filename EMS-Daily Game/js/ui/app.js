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

const appState = {
  teamTiers: ['EMT-P', 'EMT-2'],
  filterCategory: 'all',
  activeSkillCategory: 'all',
  currentScenario: null,
  engine: null,
  renderer: null,
  progress: loadProgress(),
};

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

function syncMuteButtons() {
  const muted = soundManager.isMuted();
  document.querySelectorAll('.btn-mute-toggle').forEach((btn) => {
    btn.textContent = muted ? '🔇 靜音' : '🔊 音效開';
    btn.classList.toggle('is-muted', muted);
    btn.setAttribute('aria-pressed', muted ? 'true' : 'false');
  });
}

// ==================== 畫面切換 ====================
function showView(viewId) {
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('view-active'));
  const target = document.getElementById(viewId);
  if (target) target.classList.add('view-active');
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
  const html = Object.values(TIER_INFO)
    .map(
      (t) => `
      <div class="finding-box" style="border-left-color:${t.badgeColor}; margin-bottom:10px;">
        <strong>${t.code} — ${t.name}</strong>
        <p style="margin-top:4px; font-size:0.86rem;">${t.desc}</p>
      </div>`
    )
    .join('');
  openModal('🎖️ 臺北市救護技術員分級操作權限百科', html);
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
    ? '⚡ ALS 高級救護編組（解鎖附錄 VII 藥物/插管/針刺減壓/O1）'
    : has2
      ? '💧 BLS 中級救護編組（可測血糖/IV/12導程 EKG/SGA/M-CPR）'
      : '🛡️ BLS 初級救護編組（基礎評估/止血帶/CPR+AED/檢傷）';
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
  appState.currentScenario = scenario;
  appState.activeSkillCategory = 'all';
  appState.engine = new GameEngine(scenario, appState.teamTiers);

  showView('view-game');

  const canvas = document.getElementById('game-canvas');
  if (appState.renderer) appState.renderer.stop();
  appState.renderer = new SceneRenderer(canvas, (patientId) => {
    appState.engine.selectPatient(patientId);
    renderGameUI();
  });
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
  const findingsEl = document.getElementById('clinical-findings');
  findingsEl.innerHTML = (selPatient?.revealedFindings || [])
    .map((f) => `<div class="finding-box">${f}</div>`)
    .join('');

  const logEl = document.getElementById('action-log');
  logEl.innerHTML = st.logs
    .map((l) => `<div class="log-entry log-${l.type}"><strong>[R${l.turn}]</strong> ${l.text}</div>`)
    .join('');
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

  const res = engine.performAction(skillId);
  if (res.openModal === 'triage') {
    soundManager.play('click');
    openTriageModal(res.targetPatient, skillId, emtIdx, targetIdx);
    return;
  }

  if (!res.ok) {
    soundManager.play('locked');
    renderGameUI();
    return;
  }

  if (skillId === 'aed_analyze' || skillId === 'manual_defib') {
    soundManager.play('defib');
  } else if (skillId === 'load_stretcher') {
    soundManager.play('siren');
  } else if (res.color === '#DC2626') {
    soundManager.play('warning');
  } else if (res.phaseChanged || skillId === 'arrive_hospital') {
    soundManager.play('phase');
  } else {
    soundManager.play('action');
  }

  if (res.bubbleText) {
    appState.renderer.triggerActionEffect(emtIdx, targetIdx, res.bubbleText, res.color);
  }
  renderGameUI();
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
        appState.renderer.triggerActionEffect(emtIdx, targetIdx, `🏷️ 已掛牌`, res.color);
      }
      renderGameUI();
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

  const container = document.getElementById('summary-content');
  container.innerHTML = `
    <div class="summary-hero">
      <span class="pill-tag">${appState.currentScenario.id}・${appState.currentScenario.title}</span>
      <div class="summary-stars" style="color:#f4b400;">${starsHtml}</div>
      <div class="summary-score">${summary.score} 分</div>
      <p class="muted-text" style="margin-top:6px;">
        出勤編組：主手 ${summary.team[0].tier} ＋ 副手 ${summary.team[1].tier}（最高分級：${summary.maxTier}）・耗時 ${summary.turns} 回合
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
  syncMuteButtons();
  document.querySelectorAll('.btn-mute-toggle').forEach((btn) => {
    btn.addEventListener('click', () => {
      soundManager.toggleMute();
      syncMuteButtons();
    });
  });

  document.getElementById('btn-start-game').addEventListener('click', () => {
    soundManager.play('click');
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

  // 情境分類篩選
  document.querySelectorAll('.filter-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.filter-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      appState.filterCategory = tab.dataset.filter;
      renderScenarioGrid();
    });
  });

  // 遊戲內控制
  document.getElementById('btn-quit-game').addEventListener('click', () => {
    if (appState.renderer) appState.renderer.stop();
    renderScenarioGrid();
    showView('view-select');
  });

  document.getElementById('btn-end-turn').addEventListener('click', () => {
    if (!appState.engine) return;
    soundManager.play('click');
    appState.engine.endTurn();
    renderGameUI();
  });

  document.getElementById('tab-emt-0').addEventListener('click', () => {
    appState.engine?.selectEmt(0);
    renderGameUI();
  });
  document.getElementById('tab-emt-1').addEventListener('click', () => {
    appState.engine?.selectEmt(1);
    renderGameUI();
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
