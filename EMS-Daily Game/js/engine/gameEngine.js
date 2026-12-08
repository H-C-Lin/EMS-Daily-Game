/**
 * 《救護小日常》雙 EMT 回合制與醫療程序核心引擎
 */

import { SKILLS, TIER_LEVEL, checkSkillAccess } from '../data/skills.js';

export class GameEngine {
  constructor(scenario, teamTiers) {
    this.scenario = scenario;
    this.state = this._createInitialState(scenario, teamTiers);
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
      logs: [
        {
          turn: 1,
          type: 'dispatch',
          text: scenario.dispatchText,
        },
        {
          turn: 1,
          type: 'hint',
          text: `【G2 現場評估提醒】${scenario.safetyHint}`,
        },
      ],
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
      this.endTurn();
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
        msg = `${emt.label} 以標準化 METHANE 格式回報救指中心（重大事故、仁愛敦南路口、連環追撞、5 名傷患含幼童、請求多車與警力支援）！`;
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
      case 'prehospital_us': {
        const finding = patient.findings?.[skill.id];
        if (finding) {
          if (!patient.revealedFindings.includes(finding)) {
            patient.revealedFindings.push(finding);
          }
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
      case 'o2_nrb':
      case 'o2_nc':
      case 'bvm_vent':
      case 'opa_npa':
      case 'sga_insert':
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
        patient.statusFlags.pelvicStabilized = true;
        patient.vitals.sbp = Math.min(105, patient.vitals.sbp + 8);
        msg = `${emt.label} 正確包覆【骨盆固定帶】穩定骨盆環，減少骨盆腔內出血風險！`;
        color = '#2A9D8F';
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
        if (patient.vitals.sbp > 0 && patient.vitals.sbp < 115) {
          patient.vitals.sbp = Math.min(116, patient.vitals.sbp + 14);
          patient.vitals.dbp = Math.min(74, patient.vitals.dbp + 8);
        }
        msg = `${emt.label} 建立大口徑周邊靜脈路徑並輸注 0.9% NaCl 生理食鹽水，維持組織與器官灌流！`;
        color = '#0EA5E9';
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
      case 'start_group_call':
        f.groupCalled = true;
        state.patients.forEach((p) => {
          if (p.canWalk) {
            p.triageAssigned = 'green';
            p.triageRevealed = true;
          }
        });
        msg = `📢 ${emt.label} 自我介紹並高喊「能自行行走的傷患請到安全區集合！」→ 1號乘客能自行行走，立即歸類為【輕傷（綠色）】！`;
        color = '#2A9D8F';
        break;

      case 'triage_patient': {
        const chosen = extraPayload.triageColor;
        patient.triageAssigned = chosen;
        patient.triageRevealed = true;
        const isCorrect = chosen === patient.triageExpected;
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
        msg = `🚑 兩位 EMT 協力將傷病患安全搬運上救護車，切換至【G6 車內照護】階段！`;
        color = '#E63946';
        break;

      case 'position_care':
        msg = `${emt.label} 依 G6 註 4 調整最適送醫姿勢並繫妥擔架床固定帶，持續監測生命徵象！`;
        color = '#2A9D8F';
        break;

      case 'arrive_hospital':
        state.phase = 'hospital';
        msg = `🏥 救護車於抵院前 100 公尺調低警鳴器並停妥急診指定車位，進入【G7 到院傷病患交接】！`;
        color = '#0284C7';
        break;

      default:
        break;
    }

    this._addLog(color === '#DC2626' ? 'warning' : 'action', msg);
    return { message: msg, bubbleText, color };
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
    if (state.phase === 'scene_care' || state.phase === 'ambulance') {
      for (const p of state.patients) {
        if (p.statusFlags?.severeBleeding && !p.statusFlags?.tqApplied) {
          p.vitals.sbp = Math.max(60, p.vitals.sbp - 6);
          p.vitals.hr = Math.min(155, p.vitals.hr + 6);
          this._addLog('warning', `⚠️ ${p.name} 大出血尚未止住！收縮壓降至 ${p.vitals.sbp} mmHg，請儘速使用【外傷用止血帶】！`);
        }
        if (p.statusFlags?.tensionPneumo && !p.statusFlags?.decompressed && !p.treatments?.o2_nrb) {
          p.vitals.spo2 = Math.max(74, p.vitals.spo2 - 3);
          this._addLog('warning', `⚠️ ${p.name} 張力性氣胸缺氧惡化（SpO2 ${p.vitals.spo2}%），請儘速高濃度給氧${this.getMaxTeamTier() === 'EMT-P' ? '並執行針刺減壓' : '並儘速後送'}！`);
        }
      }
    }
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
   * 產出情境結束後的任務總評報告
   */
  buildSummary() {
    const s = this.state;
    const f = s.flags;
    const done = s.doneSkills;
    const maxTier = this.getMaxTeamTier();
    const maxTierLevel = TIER_LEVEL[maxTier];
    const p1 = s.patients[0];

    const checkObjective = (objId) => {
      switch (this.scenario.id) {
        case 'M-01':
          if (objId === 'safe') return f.basicPPE;
          if (objId === 'assess') return done.has('primary_assess');
          if (objId === 'cpr') return done.has('hpcpr');
          if (objId === 'defib') return done.has('aed_analyze') || done.has('manual_defib');
          if (objId === 'airway') return done.has('bvm_vent') || done.has('opa_npa') || done.has('sga_insert') || done.has('eti_intubation');
          if (objId === 'als_meds') return done.has('iv_ns') && done.has('epi_ohca');
          if (objId === 'rosc') return done.has('rosc_care') && p1.statusFlags.rosc;
          if (objId === 'ekg') return done.has('ekg_12lead');
          if (objId === 'handover') return f.handoverCorrect === true;
          return false;

        case 'M-02':
          if (objId === 'safe') return f.basicPPE;
          if (objId === 'assess') return done.has('primary_assess') || done.has('vitals_check');
          if (objId === 'opqrst') return done.has('history_opqrst');
          if (objId === 'ekg12') return done.has('ekg_12lead');
          if (objId === 'bilateral') return done.has('bilateral_bp');
          if (objId === 'ntg_asa') {
            const hasNtg = done.has('assist_ntg') || done.has('give_ntg_p');
            return maxTier === 'EMT-P' ? (hasNtg && done.has('give_aspirin')) : hasNtg;
          }
          if (objId === 'notify') return f.hospitalNotified;
          if (objId === 'handover') return f.handoverCorrect === true;
          return false;

        case 'M-03':
          if (objId === 'safe') return f.basicPPE;
          if (objId === 'assess') return done.has('primary_assess') || done.has('vitals_check');
          if (objId === 'onset') return done.has('history_opqrst');
          if (objId === 'stroke') return done.has('stroke_scale');
          if (objId === 'glucose') return done.has('check_glucose');
          if (objId === 'position') return done.has('position_care') && f.hospitalNotified;
          if (objId === 'handover') return f.handoverCorrect === true;
          return false;

        case 'T-01':
          if (objId === 'safe') return f.traumaPPE && f.conesPlaced;
          if (objId === 'tq') return p1.statusFlags.tqApplied === true;
          if (objId === 'smr') return done.has('smr_collar');
          if (objId === 'o2_warm') return done.has('o2_nrb') && done.has('keep_warm');
          if (objId === 'iv') return done.has('iv_ns');
          if (objId === 'txa') return done.has('give_transamine');
          if (objId === 'notify') return f.hospitalNotified;
          if (objId === 'handover') return f.handoverCorrect === true;
          return false;

        case 'T-02':
          if (objId === 'safe') return f.traumaPPE;
          if (objId === 'smr') return done.has('smr_collar');
          if (objId === 'exam') return done.has('trauma_expose_exam');
          if (objId === 'o2') return done.has('o2_nrb') || done.has('bvm_vent');
          if (objId === 'needle') return p1.statusFlags.decompressed === true;
          if (objId === 'iv_tbi') return done.has('iv_ns');
          if (objId === 'notify') return f.hospitalNotified;
          if (objId === 'handover') return f.handoverCorrect === true;
          return false;

        case 'T-03':
          if (objId === 'safe') return f.traumaPPE;
          if (objId === 'assess') return done.has('trauma_expose_exam') || done.has('primary_assess');
          if (objId === 'pelvic') return done.has('pelvic_binder');
          if (objId === 'iv') return done.has('iv_ns');
          if (objId === 'ekg3') return done.has('ekg_3lead');
          if (objId === 'online_nahco3') return f.onlineMDApproved && done.has('give_nahco3');
          if (objId === 'pain') return done.has('give_analgesia') || f.hospitalNotified;
          if (objId === 'handover') return f.handoverCorrect === true;
          return false;

        case 'S-01':
          if (objId === 'evac') return f.coEvacuated && !f.coLightTrapTriggered;
          if (objId === 'backup') return f.backupCalled;
          if (objId === 'pat') return done.has('pat_pediatric');
          if (objId === 'o2_p1') return !!s.patients[0]?.treatments?.o2_nrb;
          if (objId === 'o2_p2') return !!s.patients[1]?.treatments?.o2_nrb;
          if (objId === 'notify') return f.hospitalNotified;
          if (objId === 'handover') return f.handoverCorrect === true;
          return false;

        case 'S-02':
          if (objId === 'safe') return f.traumaPPE && f.conesPlaced;
          if (objId === 'methane') return f.methaneReported;
          if (objId === 'group') return f.groupCalled;
          if (objId === 'triage_all') {
            return s.patients.every((p) => p.triageAssigned === p.triageExpected);
          }
          return false;

        default:
          return false;
      }
    };

    let earned = 0;
    let totalApplicable = 0;
    const evaluation = this.scenario.objectives.map((obj) => {
      const reqLevel = TIER_LEVEL[obj.minTier] || 1;
      const applicable = maxTierLevel >= reqLevel;
      const passed = applicable ? checkObjective(obj.id) : null;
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

    // 陷阱扣分（例如 CO 中毒開電燈）
    const penalty = s.flags.coLightTrapTriggered ? 15 : 0;
    const rawPercent = totalApplicable > 0 ? Math.round((earned / totalApplicable) * 100) : 100;
    const score = Math.max(0, Math.min(100, rawPercent - penalty));
    const stars = score >= 85 ? 3 : score >= 60 ? 2 : 1;

    return {
      score,
      stars,
      turns: s.turn,
      team: s.team,
      maxTier,
      evaluation,
      warnings: s.warnings,
      logs: s.logs,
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

  _addLog(type, text) {
    this.state.logs.unshift({
      turn: this.state.turn,
      type,
      text,
    });
  }
}
