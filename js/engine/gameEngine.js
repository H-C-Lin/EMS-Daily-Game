/**
 * 《救護小日常》雙 EMT 回合制與醫療程序核心引擎
 */

import { SKILLS, TIER_LEVEL, checkSkillAccess } from '../data/skills.js';

export class GameEngine {
  constructor(scenario, teamTiers) {
    this.scenario = scenario;
    this.state = this._createInitialState(scenario, teamTiers);
    this._addLog('dispatch', scenario.dispatchText);
    this._addLog('hint', `【G2 現場評估提醒】${scenario.safetyHint}`);
  }

  _createInitialState(scenario, teamTiers) {
    const patients = scenario.patients.map((p) => ({
      ...JSON.parse(JSON.stringify(p)),
      treatments: {},
      revealedFindings: [],
      triageAssigned: null,
      triageRevealed: false,
    }));

    return {
      scenario,
      phase: 'scene_safety', // scene_safety -> scene_care -> ambulance -> hospital -> finished
      turn: 1,
      startedAt: Date.now(),
      eventSeq: 0,
      activeEmtIndex: 0,
      selectedPatientId: patients[0]?.id || null,
      team: [
        { id: 'emtA', label: '主手', tier: teamTiers[0] || 'EMT-2', acted: false, lastAction: '' },
        { id: 'emtB', label: '副手', tier: teamTiers[1] || 'EMT-1', acted: false, lastAction: '' },
      ],
      patients,
      flags: {
        basicPPE: false,
        traumaPPE: false,
        conesPlaced: false,
        coEvacuated: false,
        coLightTrapTriggered: false,
        snakeTrapTriggered: false,
        policeArrived: false,
        hazardCleared: false,
        cbrneIsolated: false,
        fireStaged: false,
        backupCalled: false,
        methaneReported: false,
        onlineMDApproved: false,
        hospitalNotified: false,
        groupCalled: false,
        aedCount: 0,
        cprCycles: 0,
        handoverCorrect: null,
      },
      doneSkills: new Set(),
      warnings: [],
      logs: [],
    };
  }

  getMaxTeamTier() {
    const levels = this.state.team.map((e) => TIER_LEVEL[e.tier] || 1);
    const maxL = Math.max(...levels);
    return maxL === 3 ? 'EMT-P' : maxL === 2 ? 'EMT-2' : 'EMT-1';
  }

  selectEmt(index) {
    if (index === 0 || index === 1) {
      this.state.activeEmtIndex = index;
    }
  }

  selectPatient(patientId) {
    if (this.state.patients.some((p) => p.id === patientId)) {
      this.state.selectedPatientId = patientId;
    }
  }

  getSelectedPatient() {
    return this.state.patients.find((p) => p.id === this.state.selectedPatientId) || this.state.patients[0];
  }

  /**
   * 執行單項技術行動
   * @returns {{ ok: boolean, message: string, effectType?: string, openModal?: string, phaseChanged?: boolean }}
   */
  performAction(skillId, extraPayload = {}) {
    const state = this.state;
    const emt = state.team[state.activeEmtIndex];
    const skill = SKILLS[skillId];

    if (!skill) return { ok: false, message: '無效的處置項目。' };
    if (emt.acted) {
      return { ok: false, message: `${emt.label}（${emt.tier}）本回合已執行過行動，請切換另一位隊員或結束回合。` };
    }

    // 1. 檢查階段是否允許
    if (!skill.allowedPhases.includes(state.phase)) {
      return { ok: false, message: `目前階段尚不適用【${skill.name}】，請先完成前置階段流程。` };
    }

    // 2. 檢查分級權限與 O1 線上醫療指導
    const access = checkSkillAccess(skillId, emt.tier, state.flags.onlineMDApproved);
    if (!access.allowed) {
      this._addLog('warning', `⛔ ${emt.label}(${emt.tier}) 無法執行【${skill.name}】：${access.reason}`);
      return { ok: false, message: access.reason };
    }

    // 特殊檢查：A1 氣管內管插管於非 OHCA 情境（如 T-02 腦傷）依手冊標記「*」須先經 O1 線上醫療指導
    const patient = this.getSelectedPatient();
    if (skillId === 'eti_intubation' && !patient.statusFlags?.ohca && !state.flags.onlineMDApproved) {
      const msg = '非 OHCA 傷病患執行【A1 氣管內管插管】於手冊標記「*」，須先透過【O1 申請線上醫療指導】取得醫師同意！';
      this._addLog('warning', `📞 ${msg}`);
      return { ok: false, message: msg };
    }

    // 特殊互動：S-02 檢傷掛牌需要玩家選擇顏色
    if (skillId === 'triage_patient' && !extraPayload.triageColor) {
      return { ok: true, openModal: 'triage', targetPatient: patient };
    }

    // 標記已行動
    emt.acted = true;
    emt.lastAction = skill.name;
    state.doneSkills.add(skillId);

    // 執行具體臨床效果
    const result = this._applySkillEffect(skill, emt, patient, extraPayload);

    // 檢查是否達成現場安全評估階段 -> 自動進入現場救護
    if (state.phase === 'scene_safety' && this._isSafetyComplete()) {
      state.phase = 'scene_care';
      this._addLog('phase', '✅ 現場安全評估（G2）完成！兩位 EMT 安全接近傷病患，進入【現場救護處置】階段。');
      result.phaseChanged = true;
    }

    // 若兩位 EMT 均已行動，自動推進回合；否則切換到另一位尚未行動的隊員
    if (state.team.every((e) => e.acted) && state.phase !== 'hospital' && state.phase !== 'finished') {
      const turnRes = this.endTurn();
      if (turnRes?.deteriorated) {
        result.deteriorated = true;
      }
    } else {
      const otherIdx = state.activeEmtIndex === 0 ? 1 : 0;
      if (!state.team[otherIdx].acted) {
        state.activeEmtIndex = otherIdx;
      }
    }

    return { ok: true, ...result };
  }

  _isSafetyComplete() {
    const req = this.scenario.requiredSafety || [];
    return req.every((reqSkill) => this.state.doneSkills.has(reqSkill));
  }

  _applySkillEffect(skill, emt, patient, extraPayload) {
    const state = this.state;
    const f = state.flags;
    let msg = `${emt.label}(${emt.tier}) 對 ${patient.name} 執行【${skill.name}】。`;
    let bubbleText = `${skill.icon} ${skill.name.slice(0, 10)}`;
    let color = '#1D6FA5';
    let logType = null;
    let logExtra = {};
    let roscTriggered = false;
    let triageCorrect = null;

    // 記錄至患者處置表
    patient.treatments[skill.id] = true;

    switch (skill.id) {
      case 'ppe_basic':
        f.basicPPE = true;
        msg = `${emt.label} 完成自我保護裝備（手套、口罩）並依 PAUSE 確認現場環境。`;
        color = '#2A9D8F';
        break;

      case 'ppe_trauma':
        f.traumaPPE = true;
        f.basicPPE = true;
        msg = `${emt.label} 穿戴頭盔、高反光背心與護目鏡，強化外傷現場防護！`;
        color = '#2A9D8F';
        break;

      case 'traffic_cones':
        f.conesPlaced = true;
        msg = `${emt.label} 於車禍上游 30 公尺（40 步）擺放三角錐警戒，並確認車輛熄火。`;
        color = '#F97316';
        break;

      case 'co_turn_on_light':
        f.coLightTrapTriggered = true;
        state.warnings.push('【嚴重安全違規】CO/氣體外洩現場開啟電燈開關可能引發氣爆（G2 註 2 嚴禁開啟電源）！');
        msg = '⚠️ 危險！開啟室內電燈開關產生火花風險！G2 註 2 規定疑似 CO 中毒「切勿開啟電源開關」，應立即搬運至戶外通風處！';
        color = '#DC2626';
        break;

      case 'co_evacuate':
        f.coEvacuated = true;
        state.patients.forEach((p) => {
          p.statusFlags.evacuated = true;
        });
        msg = `${emt.label} 立即將兩名傷病患緊急搬運至戶外通風安全區，終止一氧化碳暴露！`;
        color = '#2A9D8F';
        break;

      case 'call_backup':
        f.backupCalled = true;
        msg = `${emt.label} 已回報救災救護指揮中心請求相關單位／救災車組支援！`;
        color = '#0284C7';
        break;

      case 'methane_report':
        f.methaneReported = true;
        f.backupCalled = true;
        msg = `${emt.label} 以標準化 METHANE 格式回報救指中心（${this.scenario.methaneText || '重大事故、請求大量傷病患多車支援'}）`;
        color = '#0284C7';
        break;

      case 'wait_police':
        f.policeArrived = true;
        state.patients.forEach((p) => {
          if (p.statusFlags) p.statusFlags.policeOnScene = true;
        });
        msg = `👮 ${emt.label} 已確認 110 警力到場控場戒護並保持逃生動線順暢，現場轉為安全可介入狀態！`;
        color = '#2A9D8F';
        break;

      case 'scene_clear_hazard':
        f.hazardCleared = true;
        msg = `${emt.label} 迅速排除周邊危險物品／帶離危害源（蜂群或毒蛇出沒點），建立安全救護空間！`;
        color = '#2A9D8F';
        break;

      case 'cbrne_rain':
        f.cbrneIsolated = true;
        msg = `☣️ ${emt.label} 依 G2 執行【CBRNE RAIN】：識別不明氣體與群體症狀，移動至上風上坡處並劃定初步熱區隔離管制！`;
        color = '#2A9D8F';
        break;

      case 'fire_staging':
        f.fireStaged = true;
        msg = `🚒 ${emt.label} 於火場外圍安全區集結救護車並規劃送醫動線，安全接手救災人員救出之傷患！`;
        color = '#2A9D8F';
        break;

      case 'poison_center':
        msg = `☎️ ${emt.label} 已將現場殘餘毒藥物與藥瓶密封標記帶至醫院，並視需要聯繫台北榮總毒物諮詢中心（02-2871-7121）！`;
        color = '#0284C7';
        break;

      case 'psych_query_registry':
        msg = `📋 ${emt.label} 已回報救指中心向衛生局查詢是否為精神照護列管個案，必要時諮詢社區緊急個案醫療小組！`;
        color = '#0284C7';
        break;

      case 'online_md':
        f.onlineMDApproved = true;
        msg = `📞 ${emt.label}(EMT-P) 透過救指中心啟動三方通話連線臺大醫療指導醫師，醫師核准執行標記「*」之緊急醫囑！`;
        color = '#D97706';
        break;

      case 'notify_hospital':
        f.hospitalNotified = true;
        msg = `${emt.label} 無線電通報合作急救責任醫院（主訴、處置、生命徵象與預計到院時間），請院方先行準備！`;
        color = '#0284C7';
        break;

      // 評估類
      case 'primary_assess':
      case 'history_opqrst':
      case 'trauma_expose_exam':
      case 'stroke_scale':
      case 'bilateral_bp':
      case 'check_glucose':
      case 'ekg_12lead':
      case 'ekg_3lead':
      case 'pat_pediatric':
      case 'prehospital_us':
      case 'burn_assess':
      case 'psych_assess':
      case 'apgar_assess': {
        const finding = patient.findings?.[skill.id];
        if (finding) {
          if (!patient.revealedFindings.some((item) => item.skillId === skill.id && item.text === finding)) {
            const meta = this._nextMeta();
            patient.revealedFindings.push({
              ...meta,
              skillId: skill.id,
              skillName: skill.name,
              text: finding,
            });
          }
          logType = 'finding';
          logExtra = {
            patientId: patient.id,
            patientName: patient.name,
            skillId: skill.id,
            skillName: skill.name,
          };
          msg = `【${skill.name}】${finding}`;
        } else {
          msg = `${emt.label} 完成 ${patient.name} 之【${skill.name}】，數值與臨床狀態已更新。`;
        }
        color = '#0284C7';
        break;
      }

      case 'vitals_check':
        msg = `${emt.label} 量測 ${patient.name} 生命徵象：GCS ${patient.vitals.gcs}、HR ${patient.vitals.hr}、RR ${patient.vitals.rr}、BP ${patient.vitals.sbp}/${patient.vitals.dbp}、SpO2 ${patient.vitals.spo2}%。`;
        color = '#0284C7';
        break;

      // 急救與循環
      case 'hpcpr':
        f.cprCycles += 1;
        msg = `${emt.label} 執行高品質 CPR（用力壓 ≧5cm、100–120 次/分、胸回彈、莫中斷）！`;
        if (patient.statusFlags?.ohca && f.aedCount >= 2 && !patient.statusFlags.rosc) {
          this._triggerROSC(patient);
          roscTriggered = true;
          msg += ' 🎉 患者出現自主脈搏與呼吸，ETCO2 遽增至 42 mmHg —— 恢復自主循環（ROSC）！請執行【A4 復甦後照護】！';
        }
        color = '#E63946';
        break;

      case 'aed_analyze':
      case 'manual_defib':
        f.aedCount += 1;
        if (patient.statusFlags?.ohca && !patient.statusFlags.rosc) {
          if (f.aedCount === 1) {
            msg = `⚡ ${emt.label} 第 1 次心律分析：可電擊心律（VF）！完成安全去顫 1 次，請立即接續高品質 CPR 2 分鐘！`;
          } else {
            this._triggerROSC(patient);
            roscTriggered = true;
            msg = `⚡ ${emt.label} 第 2 次心律分析並去顫後，患者恢復自主循環（ROSC）！脈搏回復、血壓 96/62 mmHg，請立即執行【A4 復甦後照護】並安排 12 導程 EKG！`;
          }
        } else {
          msg = `${emt.label} 已備妥並貼妥 AED 貼片持續監測心律，防範突發 OHCA。`;
        }
        color = '#D97706';
        break;

      case 'mcpr_setup':
        msg = `${emt.label} 架設機械 CPR（M-CPR）以利搬運過程維持不間斷高品質按壓。`;
        color = '#1D6FA5';
        break;

      case 'rosc_care':
        if (patient.statusFlags?.rosc) {
          patient.vitals.spo2 = 95;
          patient.vitals.sbp = Math.max(patient.vitals.sbp, 102);
          patient.vitals.dbp = Math.max(patient.vitals.dbp, 66);
          msg = `💚 ${emt.label} 執行【A4 復甦後照護】：停止 M-CPR、保留監測貼片、維持 SpO2 95% (90–98%) 與 MAP ≧ 65 mmHg！`;
          color = '#2A9D8F';
        } else {
          msg = `${emt.label} 準備復甦後照護設備（請待患者恢復自主循環 ROSC 後再執行）。`;
        }
        break;

      // 呼吸道與給氧
      case 'sga_insert':
        if (patient.statusFlags?.choking && !patient.statusFlags?.airwayCleared) {
          state.warnings.push('【呼吸道禁忌】A3 要旨二與 A2 註 1 規定：明顯異物哽塞排除前不可放置 SGA！');
          msg = '⚠️ 禁忌警告！異物尚未排除前不可放置聲門上呼吸道 (SGA)，請先執行異物排除（背擊腹推或 EMT-P 喉頭鏡異物夾）！';
          color = '#DC2626';
          break;
        }
        if (patient.vitals.spo2 > 0 && patient.vitals.spo2 < 96) {
          patient.vitals.spo2 = Math.min(98, patient.vitals.spo2 + 9);
        }
        msg = `${emt.label} 潤滑並正確置入聲門上呼吸道裝置 (SGA)，接上 BVM 確認雙側胸部起伏良好！`;
        color = '#0EA5E9';
        break;

      case 'o2_nrb':
      case 'o2_nc':
      case 'bvm_vent':
      case 'opa_npa':
      case 'eti_intubation':
        if (patient.vitals.spo2 > 0 && patient.vitals.spo2 < 96) {
          patient.vitals.spo2 = Math.min(98, patient.vitals.spo2 + (skill.id === 'o2_nc' ? 4 : 9));
        }
        if (skill.id === 'eti_intubation') {
          patient.vitals.etco2 = 38;
          msg = `${emt.label}(EMT-P) 完成【A1 氣管內管插管】，聽診 5 點確認並以 Capnography 通氣 6 次顯示正常波形（ETCO2 38 mmHg）！`;
        } else if (skill.id === 'o2_nrb') {
          msg = `${emt.label} 為 ${patient.name} 戴上純氧面罩（15 L/min）高濃度給氧，血氧穩定提升！`;
        }
        color = '#0EA5E9';
        break;

      case 'suction_airway':
        if (patient.vitals.spo2 > 0 && patient.vitals.spo2 < 95) {
          patient.vitals.spo2 = Math.min(96, patient.vitals.spo2 + 4);
        }
        msg = `${emt.label} 迅速執行口咽抽吸清除嘔吐物與泡沫分泌物，維持上呼吸道暢通！`;
        color = '#0EA5E9';
        break;

      case 'choking_relief':
        if (patient.statusFlags?.choking) {
          patient.statusFlags.airwayCleared = true;
          patient.vitals.spo2 = Math.min(92, patient.vitals.spo2 + 8);
          msg = `🤲 ${emt.label} 執行【A3 異物哽塞排除】（5 次背部拍擊＋5 次腹部快速推壓），成功鬆動並排除口中異物！`;
          color = '#2A9D8F';
        } else {
          msg = `${emt.label} 檢查上呼吸道目前無明顯異物阻塞。`;
        }
        break;

      case 'magill_forceps':
        if (patient.statusFlags?.choking) {
          patient.statusFlags.airwayCleared = true;
          patient.vitals.spo2 = Math.min(94, patient.vitals.spo2 + 10);
          msg = `🔧 ${emt.label}(EMT-P) 使用喉頭鏡目視上呼吸道並以異物夾成功夾出梗塞硬糖！請立即給予通氣與評估脈搏！`;
          color = '#2A9D8F';
        } else {
          msg = `${emt.label}(EMT-P) 以喉頭鏡檢視聲門未發現異物。`;
        }
        break;

      case 'assist_bronchodilator':
        patient.vitals.spo2 = Math.min(96, patient.vitals.spo2 + 5);
        patient.vitals.rr = Math.max(20, patient.vitals.rr - 5);
        msg = `💨 ${emt.label} 協助 ${patient.name} 使用本人短效支氣管擴張劑（Berotec MDI 2 劑間隔 1 分鐘），哮鳴音略微緩解！`;
        color = '#2A9D8F';
        break;

      case 'nebulizer_therapy':
        patient.vitals.spo2 = Math.min(97, patient.vitals.spo2 + 7);
        patient.vitals.rr = Math.max(18, patient.vitals.rr - 7);
        msg = `🌫️ ${emt.label}(EMT-P) 確認 ≧1 歲無心肌梗塞病史後給予氣霧治療（Atrovent + Albuterol，O2 6L/min 霧化），呼吸困難明顯改善！`;
        color = '#2A9D8F';
        break;

      case 'vagal_maneuver':
        if (patient.vitals.sbp < 90 || patient.statusFlags?.unstableTachycardia) {
          state.warnings.push('【M9 禁忌】SBP < 90mmHg 或不穩定寬 QRS 頻脈不可施行迷走神經刺激術，應申請 O1 *同步心臟整流！');
          msg = '⚠️ 禁忌警告！患者血壓低於 90mmHg 且屬不穩定寬 QRS 頻脈，依 M9 註 4 不可施行迷走神經刺激術！';
          color = '#DC2626';
        } else {
          patient.vitals.hr = 92;
          patient.vitals.rhythm = 'NSR';
          msg = `${emt.label}(EMT-P) 指導病患完成 Modified Valsalva 迷走神經刺激術，心律轉回竇性心律！`;
          color = '#2A9D8F';
        }
        break;

      case 'sync_cardioversion':
        patient.statusFlags.cardioverted = true;
        patient.vitals.hr = 88;
        patient.vitals.sbp = 112;
        patient.vitals.dbp = 70;
        patient.vitals.spo2 = 96;
        patient.vitals.gcs = 14;
        patient.vitals.consciousness = '意識漸清 (A)';
        patient.vitals.rhythm = 'NSR (整流成功)';
        msg = `⚡ ${emt.label}(EMT-P) 經 O1 線上指導核准執行【*同步心臟整流 100J】！心律成功轉回竇性心律 (HR 88)，血壓回升至 112/70 mmHg！`;
        color = '#2A9D8F';
        break;

      case 'tcp_pacing':
        patient.vitals.hr = 72;
        patient.vitals.sbp = 106;
        patient.vitals.dbp = 66;
        patient.vitals.gcs = 14;
        patient.vitals.consciousness = '意識漸清 (A)';
        patient.vitals.rhythm = 'Paced Rhythm (72)';
        msg = `📟 ${emt.label}(EMT-P) 經 O1 線上指導核准啟用【*經皮體外心臟節律器 TCP】！心率穩定於 72/分，血壓回升至 106/66 mmHg！`;
        color = '#2A9D8F';
        break;

      case 'pediatric_cpr':
        patient.vitals.hr = 108;
        patient.vitals.spo2 = Math.max(patient.vitals.spo2, 94);
        patient.vitals.crt = 2;
        msg = `🫀 ${emt.label} 依 S8 小兒通用程序立即執行高品質兒童壓胸（深度 1/3、雙人 15:2），2 分鐘後脈搏回升至 108/分、膚色轉紅潤！`;
        color = '#E63946';
        break;

      // 外傷處置
      case 'direct_pressure':
        if (patient.statusFlags?.severeBleeding) {
          msg = `${emt.label} 嘗試直接加壓包紮，但右大腿動脈噴血仍持續滲透！依 G4/T6 應儘早使用【外傷用止血帶】！`;
          color = '#F59E0B';
        } else {
          msg = `${emt.label} 完成傷口加壓包紮止血。`;
          color = '#2A9D8F';
        }
        break;

      case 'tourniquet':
        if (patient.statusFlags?.severeBleeding) {
          patient.statusFlags.tqApplied = true;
          patient.statusFlags.bleeding = false;
          patient.vitals.sbp = Math.max(patient.vitals.sbp, 92);
          msg = `🎗️ ${emt.label} 迅速綁上【外傷用止血帶】並標記時間！動脈大出血立即受控，成功守住 XABCDE 第一要務！`;
          color = '#2A9D8F';
        } else {
          msg = `${emt.label} 評估目前無肢體大出血，備妥止血帶待命。`;
        }
        break;

      case 'smr_collar':
        msg = `${emt.label} 執行脊椎減移（徒手固定＋硬式頸圈），保護頸椎安全！`;
        color = '#2A9D8F';
        break;

      case 'pelvic_binder':
        if (patient.statusFlags?.hipFracture) {
          state.warnings.push('【T4 註 2 禁忌】懷疑髖部或股骨頸骨折不宜使用骨盆固定帶，應以護木/KED/鏟式擔架協助搬運！');
          msg = '⚠️ 臨床警告！T4 註 2 明定「骨盆固定帶僅用於骨盆環骨折，髖部或股骨頸骨折不宜使用」，請改以護木/鏟式擔架固定！';
          color = '#DC2626';
        } else {
          patient.statusFlags.pelvicStabilized = true;
          patient.vitals.sbp = Math.min(105, patient.vitals.sbp + 8);
          msg = `${emt.label} 正確包覆【骨盆固定帶】穩定骨盆環，減少骨盆腔內出血風險！`;
          color = '#2A9D8F';
        }
        break;

      case 'occlusive_dressing':
        patient.statusFlags.sealed = true;
        patient.vitals.spo2 = Math.min(96, patient.vitals.spo2 + 6);
        patient.vitals.rr = Math.max(20, patient.vitals.rr - 6);
        msg = `🩹 ${emt.label} 以無菌不透氣敷料覆蓋開放性胸傷並固定其中 3 側（單向排氣閥），吸吮聲消失、血氧提升至 ${patient.vitals.spo2}%！`;
        color = '#2A9D8F';
        break;

      case 'bilateral_needle':
        patient.statusFlags.decompressed = true;
        patient.vitals.etco2 = Math.max(patient.vitals.etco2 || 0, 22);
        msg = `📍 ${emt.label}(EMT-P) 依 T1 註 4 針對多重外傷 OHCA 執行【雙側針刺減壓術】，排除張力性氣胸阻力！`;
        color = '#2A9D8F';
        break;

      case 'evisceration_care':
        msg = `🩹 ${emt.label} 妥善固定腹部穿刺異物（切勿拔除），並以生理食鹽水濕潤無菌紗布覆蓋外露臟器保濕防感染！`;
        color = '#2A9D8F';
        break;

      case 'amputation_care':
        msg = `🧊 ${emt.label} 以乾燥無菌敷料包紮殘肢；斷肢以生理食鹽水濕無菌敷料包裹入清潔袋，再放入冰水外袋並標註姓名時間（切勿直放冰塊/乾冰）！`;
        color = '#2A9D8F';
        break;

      case 'burn_dressing':
        msg = `🛏️ ${emt.label} 移除未沾黏衣物，以大尺寸無菌紗布覆蓋大面積燒傷患處並以乾淨被單覆蓋保暖（切勿弄破水泡或冰敷）！`;
        color = '#2A9D8F';
        break;

      case 'snakebite_care':
        msg = `🐍 ${emt.label} 移除患肢飾品、將患肢置於低於心臟位置並以護木固定減緩毒素擴散，記錄蛇類外觀特徵準備後送抗蛇毒血清醫院！`;
        color = '#2A9D8F';
        break;

      case 'snakebite_trap':
        f.snakeTrapTriggered = true;
        state.warnings.push('【嚴重臨床錯誤】毒蛇咬傷不可切開傷口、不可嘴吸毒液、亦不可綁動脈止血帶，以免加重組織壞死與感染！');
        msg = '⚠️ 危險錯誤！切開傷口吸毒與綁動脈止血帶會造成組織壞死與二次中毒，請改用正確【毒蛇咬傷處置】！';
        color = '#DC2626';
        break;

      case 'needle_decompression':
        if (patient.statusFlags?.tensionPneumo) {
          patient.statusFlags.decompressed = true;
          patient.vitals.spo2 = 95;
          patient.vitals.sbp = 112;
          patient.vitals.dbp = 70;
          patient.vitals.rr = 20;
          patient.vitals.hr = 104;
          msg = `📍 ${emt.label}(EMT-P) 於右側腋前線第 5 肋間執行【針刺減壓術】！聽見氣體逸出聲，患者血氧升至 95%、血壓回升至 112/70 mmHg！`;
          color = '#2A9D8F';
        } else {
          msg = `${emt.label} 評估未符合張力性氣胸針刺減壓三要件。`;
        }
        break;

      case 'keep_warm':
        patient.vitals.temp = Math.min(36.8, Number((patient.vitals.temp + 0.6).toFixed(1)));
        msg = `${emt.label} 以保溫鋁箔毯覆蓋 ${patient.name} 並加強保暖，避免低體溫惡化凝血功能！`;
        color = '#F59E0B';
        break;

      // 藥物與輸液
      case 'iv_ns':
        if (patient.statusFlags?.volumeOverload) {
          state.warnings.push('【M10 註 4 警示】急性肺水腫／體液過多徵象（端坐呼吸、肺囉音、頸靜脈怒張）不應給予大量生理食鹽水輸液！');
          msg = '⚠️ 臨床警示！患者為急性肺水腫合併體液過多，依 M10 註 4 與 M2 註 5 不應給予大量靜脈輸液以免加重肺水腫！';
          color = '#DC2626';
        } else {
          if (patient.vitals.sbp > 0 && patient.vitals.sbp < 115) {
            patient.vitals.sbp = Math.min(116, patient.vitals.sbp + 14);
            patient.vitals.dbp = Math.min(74, patient.vitals.dbp + 8);
          }
          msg = `${emt.label} 建立大口徑周邊靜脈路徑並輸注 0.9% NaCl 生理食鹽水，維持組織與器官灌流！`;
          color = '#0EA5E9';
        }
        break;

      case 'oral_glucose':
      case 'iv_d10w':
      case 'iv_d50w':
        if (patient.statusFlags?.hypoglycemia) {
          patient.statusFlags.glucoseCorrected = true;
          patient.vitals.glucose = 108;
          patient.vitals.gcs = 14;
          patient.vitals.consciousness = '意識漸清 (A)';
          msg = `🍬 ${emt.label} 執行【${skill.name}】迅速矯正低血糖！複測血糖回升至 108 mg/dL，患者意識明顯轉清（GCS 14）！`;
          color = '#2A9D8F';
        } else {
          msg = `${emt.label} 確認目前血糖非低血糖狀態（≧60 mg/dL），未常規給糖。`;
        }
        break;

      case 'give_midazolam':
        patient.statusFlags.seizureControlled = true;
        patient.statusFlags.seizing = false;
        patient.vitals.spo2 = Math.max(patient.vitals.spo2, 94);
        patient.vitals.hr = Math.min(patient.vitals.hr, 106);
        msg = `💉 ${emt.label}(EMT-P) 與副手複誦藥名劑量後給予 Midazolam 5mg IM/IV！約 2 分鐘後抽搐停止，請密切監測呼吸狀況！`;
        color = '#2A9D8F';
        break;

      case 'assist_epipen':
      case 'epi_anaphylaxis':
        patient.statusFlags.epiGiven = true;
        patient.vitals.sbp = Math.max(patient.vitals.sbp, 108);
        patient.vitals.dbp = Math.max(patient.vitals.dbp, 68);
        patient.vitals.spo2 = Math.max(patient.vitals.spo2, 95);
        patient.vitals.hr = Math.min(patient.vitals.hr, 106);
        msg = `💉 ${emt.label} 立即執行【${skill.name}】！咽喉水腫喘鳴緩解，血壓回升至 ${patient.vitals.sbp}/${patient.vitals.dbp} mmHg！`;
        color = '#2A9D8F';
        break;

      case 'give_atropine':
        if (patient.statusFlags?.stemi) {
          state.warnings.push('【M8 註 3 禁忌】STEMI 病人不可給予 Atropine！');
          msg = '⚠️ 禁忌警告！M8 註 3 明定 STEMI 病人不可給予 Atropine！';
          color = '#DC2626';
        } else {
          patient.vitals.hr = 76;
          patient.vitals.sbp = 108;
          patient.vitals.dbp = 68;
          patient.vitals.gcs = 14;
          patient.vitals.consciousness = '意識漸清 (A)';
          patient.vitals.rhythm = 'NSR (76)';
          msg = `💉 ${emt.label}(EMT-P) 排除 STEMI 後給予 Atropine 1mg IV Push！心率回升至 76/分、血壓回升至 108/68 mmHg！`;
          color = '#2A9D8F';
        }
        break;

      case 'epi_sc_asthma':
        patient.vitals.spo2 = Math.min(97, patient.vitals.spo2 + 6);
        patient.vitals.rr = Math.max(20, patient.vitals.rr - 6);
        msg = `💉 ${emt.label}(EMT-P) 經 O1 線上指導核准皮下注射 Epinephrine 0.3mg (1:1000)，支氣管痙攣顯著緩解！`;
        color = '#2A9D8F';
        break;

      case 'assist_ntg':
      case 'give_ntg_p':
        if (patient.vitals.sbp < 90) {
          state.warnings.push('收縮壓 < 90mmHg 不可給予 NTG！');
          msg = '⚠️ 警告：患者收縮壓低於 90mmHg，依 M7 註 5 不可給予 NTG！';
          color = '#DC2626';
        } else {
          msg = `${emt.label} 確認收縮壓 ≧ 90mmHg 且 48 小時內未服壯陽藥後，給予舌下 NTG 1 片，胸痛略為緩解！`;
          color = '#2A9D8F';
        }
        break;

      case 'give_aspirin':
        msg = `${emt.label}(EMT-P) 排除過敏、潰瘍出血與主動脈剝離疑慮後，給予口服 Aspirin 300mg！`;
        color = '#2A9D8F';
        break;

      case 'epi_ohca':
      case 'amiodarone':
        msg = `${emt.label}(EMT-P) 依 M1 程序經由 IV 給予【${skill.name}】並記錄給藥時間！`;
        color = '#D97706';
        break;

      case 'give_transamine':
        msg = `${emt.label}(EMT-P) 確認符合 T6 註 3 三大條件，將 TRANSAMINE 1,000mg 加入 N/S 100ml 滴注 10 分鐘！`;
        color = '#D97706';
        break;

      case 'give_nahco3':
        patient.vitals.rhythm = 'Sinus Tachycardia (穩定)';
        msg = `⚗️ ${emt.label}(EMT-P) 依醫療指導醫師同意，給予 4 Amp NaHCO3 + N/S 500ml 全速滴注並於瓶身標記藥名劑量流速（限 1 次）！心電圖高尖 T 波改善！`;
        color = '#2A9D8F';
        break;

      case 'give_analgesia':
        msg = `${emt.label}(EMT-P) 給予成人外傷到院前止痛（Penthrox / Tramadol），大幅減輕患者劇痛與焦慮！`;
        color = '#2A9D8F';
        break;

      // 搬運與檢傷
      case 'start_group_call': {
        f.groupCalled = true;
        const walkedNames = [];
        state.patients.forEach((p) => {
          if (p.canWalk) {
            p.triageAssigned = 'green';
            p.triageRevealed = true;
            walkedNames.push(p.name);
          }
        });
        msg = `📢 ${emt.label} 自我介紹並高喊「能自行行走的傷患請到安全區集合！」→ ${walkedNames.length ? walkedNames.join('、') : '可步行傷患'} 立即歸類為【輕傷（綠色）】！`;
        color = '#2A9D8F';
        break;
      }

      case 'assist_delivery':
        state.patients[0].statusFlags.delivered = true;
        msg = `👶 ${emt.label} 打開無菌生產包保護胎頭順利接生、確認排除臍帶繞頸，並依 S5 註 3 延遲夾臍帶 60 秒以上於兩處夾妥臍帶夾！`;
        color = '#2A9D8F';
        break;

      case 'newborn_care':
        msg = `🍼 ${emt.label} 以乾無菌治療巾擦乾新生兒全身並包裹頭身保暖，口鼻吸球抽吸與搓背刺激（切勿倒置），母嬰同護！`;
        color = '#2A9D8F';
        break;

      case 'umbilical_prolapse_care':
        msg = `🤰 ${emt.label} 持續安撫提醒產婦「勿用力」，擺位正躺並托高大腿及臀部高於胸部（並以無菌手套手指撐高胎兒先露部防臍帶受壓）！`;
        color = '#2A9D8F';
        break;

      case 'psych_restraint':
        msg = `🛡️ ${emt.label} 依精神衛生法第 48 條與現場員警協同執行安全檢查與保護性約束，由員警隨車戒護送往指定精神醫療機構！`;
        color = '#2A9D8F';
        break;

      case 'triage_patient': {
        const chosen = extraPayload.triageColor;
        patient.triageAssigned = chosen;
        patient.triageRevealed = true;
        const isCorrect = chosen === patient.triageExpected;
        triageCorrect = isCorrect;
        const labelMap = { red: '重傷(紅)', yellow: '中傷(黃)', green: '輕傷(綠)', black: '瀕死(黑)' };
        if (isCorrect) {
          msg = `🏷️ ${emt.label} 將 ${patient.name} 檢傷標記為【${labelMap[chosen]}】— 判斷正確！`;
          color = '#2A9D8F';
        } else {
          state.warnings.push(`${patient.name} 檢傷誤判為 ${labelMap[chosen]}（依手冊應為 ${labelMap[patient.triageExpected]}）。`);
          msg = `🏷️ ${emt.label} 將 ${patient.name} 標記為【${labelMap[chosen]}】（提示：請再核對 ${patient.isChild ? 'JumpSTART' : 'START'} 流程圖條件，可重新掛牌修正）。`;
          color = '#F59E0B';
        }
        break;
      }

      case 'load_stretcher':
        state.phase = 'ambulance';
        logType = 'phase';
        msg = `🚑 兩位 EMT 協力將傷病患安全搬運上救護車，切換至【G6 車內照護】階段！`;
        color = '#E63946';
        break;

      case 'position_care':
        msg = `${emt.label} 依 G6 註 4 調整最適送醫姿勢並繫妥擔架床固定帶，持續監測生命徵象！`;
        color = '#2A9D8F';
        break;

      case 'arrive_hospital':
        state.phase = 'hospital';
        logType = 'phase';
        msg = `🏥 救護車於抵院前 100 公尺調低警鳴器並停妥急診指定車位，進入【G7 到院傷病患交接】！`;
        color = '#0284C7';
        break;

      default:
        break;
    }

    this._addLog(logType || (color === '#DC2626' ? 'warning' : 'action'), msg, logExtra);
    return { message: msg, bubbleText, color, roscTriggered, triageCorrect };
  }

  _triggerROSC(patient) {
    patient.statusFlags.rosc = true;
    patient.vitals.hr = 88;
    patient.vitals.rr = 12;
    patient.vitals.sbp = 96;
    patient.vitals.dbp = 62;
    patient.vitals.spo2 = 93;
    patient.vitals.rhythm = 'Sinus Rhythm (ROSC)';
    patient.vitals.etco2 = 42;
    patient.vitals.consciousness = '昏迷微動 (P)';
    patient.vitals.gcs = 6;
  }

  endTurn() {
    const state = this.state;
    state.turn += 1;
    state.team.forEach((e) => {
      e.acted = false;
    });
    state.activeEmtIndex = 0;

    // 模擬回合推進後的生理惡化提醒（若關鍵威脅未解除）
    let deteriorated = false;
    if (state.phase === 'scene_care' || state.phase === 'ambulance') {
      for (const p of state.patients) {
        if (p.statusFlags?.severeBleeding && !p.statusFlags?.tqApplied) {
          p.vitals.sbp = Math.max(60, p.vitals.sbp - 6);
          p.vitals.hr = Math.min(155, p.vitals.hr + 6);
          deteriorated = true;
          this._addLog('warning', `⚠️ ${p.name} 大出血尚未止住！收縮壓降至 ${p.vitals.sbp} mmHg，請儘速使用【外傷用止血帶】！`);
        }
        if (p.statusFlags?.tensionPneumo && !p.statusFlags?.decompressed && !p.treatments?.o2_nrb) {
          p.vitals.spo2 = Math.max(74, p.vitals.spo2 - 3);
          deteriorated = true;
          this._addLog('warning', `⚠️ ${p.name} 張力性氣胸缺氧惡化（SpO2 ${p.vitals.spo2}%），請儘速高濃度給氧${this.getMaxTeamTier() === 'EMT-P' ? '並執行針刺減壓' : '並儘速後送'}！`);
        }
      }
    }
    return { deteriorated };
  }

  submitHandoverAnswer(optionIndex) {
    const q = this.scenario.handoverQuestion;
    if (!q) {
      this.state.phase = 'finished';
      return { correct: true, feedback: '任務完成！' };
    }
    const opt = q.options[optionIndex];
    this.state.flags.handoverCorrect = !!opt?.correct;
    this._addLog(opt?.correct ? 'phase' : 'warning', `【G7 交接考核】${opt?.feedback || ''}`);
    this.state.phase = 'finished';
    return { correct: !!opt?.correct, feedback: opt?.feedback || '' };
  }

  finishTriageScenario() {
    this.state.phase = 'finished';
    this._addLog('phase', '✅ 大量傷病患現場檢傷分類與通報作業完成，移交後續支援車組與現場救護官！');
  }

  /**
   * 產出情境結束後的任務總評報告（資料驅動規則評核）
   */
  buildSummary() {
    const s = this.state;
    const f = s.flags;
    const done = s.doneSkills;
    const maxTier = this.getMaxTeamTier();
    const maxTierLevel = TIER_LEVEL[maxTier];

    const ctx = {
      flags: f,
      done,
      maxTier,
      patients: s.patients,
    };

    const evalRule = (rule) => {
      if (!rule) return false;
      switch (rule.type) {
        case 'flag':
          return !!ctx.flags[rule.key];
        case 'skill':
          return ctx.done.has(rule.id);
        case 'anySkill':
          return (rule.ids || []).some((id) => ctx.done.has(id));
        case 'allSkills':
          return (rule.ids || []).every((id) => ctx.done.has(id));
        case 'patientTreatment':
          return !!ctx.patients[rule.index]?.treatments?.[rule.skillId];
        case 'patientFlag':
          return !!ctx.patients[rule.index]?.statusFlags?.[rule.key];
        case 'triageAll':
          return ctx.patients.every((p) => p.triageAssigned === p.triageExpected);
        case 'handover':
          return ctx.flags.handoverCorrect === true;
        case 'tierRule':
          return ctx.maxTier === 'EMT-P' ? evalRule(rule.p) : evalRule(rule.default);
        case 'and':
          return (rule.rules || []).every((r) => evalRule(r));
        case 'or':
          return (rule.rules || []).some((r) => evalRule(r));
        case 'not':
          return !evalRule(rule.rule);
        default:
          return false;
      }
    };

    let earned = 0;
    let totalApplicable = 0;
    const evaluation = this.scenario.objectives.map((obj) => {
      const reqLevel = TIER_LEVEL[obj.minTier] || 1;
      const applicable = maxTierLevel >= reqLevel;
      const passed = applicable ? evalRule(obj.check) : null;
      if (applicable) {
        totalApplicable += obj.points;
        if (passed) earned += obj.points;
      }
      return {
        ...obj,
        applicable,
        passed,
      };
    });

    // 陷阱扣分（例如 CO 中毒開電燈、毒蛇咬傷切開吸毒）
    const penalty = (s.flags.coLightTrapTriggered ? 15 : 0) + (s.flags.snakeTrapTriggered ? 15 : 0);
    const rawPercent = totalApplicable > 0 ? Math.round((earned / totalApplicable) * 100) : 100;
    const score = Math.max(0, Math.min(100, rawPercent - penalty));
    const stars = score >= 85 ? 3 : score >= 60 ? 2 : 1;

    const elapsedSec = Math.max(0, Math.floor((Date.now() - s.startedAt) / 1000));
    const findings = s.patients.flatMap((p) =>
      (p.revealedFindings || []).map((item) => ({
        ...item,
        patientName: p.name,
      }))
    );

    return {
      score,
      stars,
      turns: s.turn,
      elapsedSec,
      team: s.team,
      maxTier,
      evaluation,
      warnings: s.warnings,
      logs: s.logs,
      findings,
      manualRefs: this.scenario.manualRefs,
      triageResults: this.scenario.isTriageScenario
        ? s.patients.map((p) => ({
            name: p.name,
            assigned: p.triageAssigned,
            expected: p.triageExpected,
            clue: p.triageClue,
            correct: p.triageAssigned === p.triageExpected,
          }))
        : null,
    };
  }

  _nextMeta() {
    const now = Date.now();
    this.state.eventSeq += 1;
    return {
      seq: this.state.eventSeq,
      turn: this.state.turn,
      elapsedSec: Math.max(0, Math.floor((now - this.state.startedAt) / 1000)),
      timestamp: now,
    };
  }

  getLatestLog() {
    return this.state.logs[this.state.logs.length - 1] || null;
  }

  _addLog(type, text, extra = {}) {
    const meta = this._nextMeta();
    this.state.logs.push({
      ...meta,
      phase: this.state.phase,
      type,
      text,
      ...extra,
    });
  }
}
