/**
 * 《救護小日常》進階 Web Audio API 合成音效與即時生理監視器引擎
 * - 零外部合成依賴（搭配首頁「開始出勤」真實消防出勤廣播音檔 救護鈴.mp3）
 * - 支援主音量滑桿、靜音切換、即時生理監視器心跳音獨立開關
 */

const MUTE_KEY = 'ems_daily_muted_v1';
const VOLUME_KEY = 'ems_daily_volume_v1';
const MONITOR_KEY = 'ems_daily_monitor_v1';
const DISPATCH_BELL_URL = encodeURI('./救護鈴.mp3');

// 統一響度校準：讓合成提示聲與真實 MP3 音檔（救護鈴.mp3）維持一致的聽覺音量
const SFX_MASTER_BOOST = 2.2;
const DISPATCH_BELL_GAIN = 0.25;

export const SKILL_SFX_MAP = {
  // 現場安全與通報
  ppe_basic: 'ppe',
  ppe_trauma: 'ppe',
  traffic_cones: 'ppe',
  co_evacuate: 'ppe',
  co_turn_on_light: 'warning',
  call_backup: 'radio',
  methane_report: 'radio',
  online_md: 'phone_md',
  notify_hospital: 'radio',
  wait_police: 'police_siren',
  scene_clear_hazard: 'ppe',
  cbrne_rain: 'ppe',
  fire_staging: 'ppe',
  poison_center: 'phone_md',
  psych_query_registry: 'radio',

  // 評估與問診
  primary_assess: 'assess',
  vitals_check: 'monitor',
  bilateral_bp: 'monitor',
  history_opqrst: 'assess',
  check_glucose: 'monitor',
  stroke_scale: 'assess',
  ekg_12lead: 'monitor',
  ekg_3lead: 'monitor',
  trauma_expose_exam: 'assess',
  pat_pediatric: 'assess',
  prehospital_us: 'ultrasound',
  burn_assess: 'assess',
  psych_assess: 'assess',
  apgar_assess: 'assess',

  // 呼吸道與給氧
  o2_nc: 'o2_flow',
  o2_nrb: 'o2_flow',
  bvm_vent: 'o2_flow',
  opa_npa: 'airway_clear',
  sga_insert: 'airway_clear',
  eti_intubation: 'airway_clear',
  suction_airway: 'suction',
  choking_relief: 'airway_clear',
  magill_forceps: 'airway_clear',
  assist_bronchodilator: 'o2_flow',
  nebulizer_therapy: 'o2_flow',

  // 循環與心臟急救
  hpcpr: 'cpr',
  aed_analyze: 'defib',
  manual_defib: 'defib',
  mcpr_setup: 'mcpr',
  rosc_care: 'rosc',
  vagal_maneuver: 'assess',
  sync_cardioversion: 'defib',
  tcp_pacing: 'pacing',
  pediatric_cpr: 'cpr',

  // 外傷處置
  direct_pressure: 'dressing',
  tourniquet: 'tourniquet',
  smr_collar: 'tourniquet',
  splint_fracture: 'tourniquet',
  pelvic_binder: 'tourniquet',
  needle_decompression: 'needle_release',
  keep_warm: 'dressing',
  occlusive_dressing: 'dressing',
  bilateral_needle: 'needle_release',
  evisceration_care: 'dressing',
  amputation_care: 'dressing',
  burn_dressing: 'dressing',
  snakebite_care: 'dressing',
  snakebite_trap: 'warning',

  // 藥物與輸液
  iv_ns: 'iv_drip',
  oral_glucose: 'injection',
  iv_d10w: 'iv_drip',
  iv_d50w: 'iv_drip',
  epi_ohca: 'injection',
  amiodarone: 'injection',
  assist_ntg: 'injection',
  give_ntg_p: 'injection',
  give_aspirin: 'injection',
  give_transamine: 'iv_drip',
  give_analgesia: 'injection',
  give_nahco3: 'iv_drip',
  give_dirty_epi: 'iv_drip',
  give_midazolam: 'injection',
  assist_epipen: 'injection',
  epi_anaphylaxis: 'injection',
  give_atropine: 'injection',
  epi_sc_asthma: 'injection',

  // 搬運、檢傷與交接
  start_group_call: 'triage_ok',
  triage_patient: 'triage_ok',
  load_stretcher: 'siren',
  position_care: 'dressing',
  arrive_hospital: 'arrive',
  assist_delivery: 'delivery',
  newborn_care: 'delivery',
  umbilical_prolapse_care: 'delivery',
  psych_restraint: 'ppe',
};

class SoundManager {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.compressor = null;
    this.noiseBuffer = null;

    this.muted = this._loadMuted();
    this.volume = this._loadVolume();
    this.monitorEnabled = this._loadMonitorEnabled();

    // 首頁真實消防出勤廣播音檔（救護鈴.mp3）
    this.dispatchAudio = null;

    // 即時生理監視器狀態
    this._monitorTimer = null;
    this._monitorConfig = null;

    // 現場環境警報狀態（例如 CO 偵測器警報）
    this._coAlarmTimer = null;
    this._coAlarmActive = false;
  }

  _loadMuted() {
    try {
      return localStorage.getItem(MUTE_KEY) === '1';
    } catch {
      return false;
    }
  }

  _loadVolume() {
    try {
      const raw = localStorage.getItem(VOLUME_KEY);
      if (raw === null) return 0.75;
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : 0.75;
    } catch {
      return 0.75;
    }
  }

  _loadMonitorEnabled() {
    try {
      const raw = localStorage.getItem(MONITOR_KEY);
      return raw === null ? true : raw === '1';
    } catch {
      return true;
    }
  }

  _ensureContext() {
    if (this.muted || this.volume <= 0) return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -10;
      this.compressor.knee.value = 12;
      this.compressor.ratio.value = 4;
      this.compressor.attack.value = 0.005;
      this.compressor.release.value = 0.12;
      this.masterGain.gain.value = this.muted ? 0 : this.volume * SFX_MASTER_BOOST;
      this.masterGain.connect(this.compressor);
      this.compressor.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    this._syncMasterGain();
    return this.ctx;
  }

  _syncMasterGain() {
    const effective = this.muted ? 0 : this.volume;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(effective * SFX_MASTER_BOOST, this.ctx.currentTime, 0.015);
    }
    if (this.dispatchAudio) {
      this.dispatchAudio.volume = Math.max(0, Math.min(1, effective * DISPATCH_BELL_GAIN));
      if (effective <= 0) {
        this.stopDispatchBell();
      }
    }
  }

  _getNoiseBuffer(ctx) {
    if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
      return this.noiseBuffer;
    }
    const len = ctx.sampleRate; // 1 秒白雜訊
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buffer;
    return buffer;
  }

  // ==================== 設定查詢與控制 ====================
  isMuted() {
    return this.muted;
  }

  getVolume() {
    return this.volume;
  }

  isMonitorEnabled() {
    return this.monitorEnabled;
  }

  toggleMute() {
    this.muted = !this.muted;
    try {
      localStorage.setItem(MUTE_KEY, this.muted ? '1' : '0');
    } catch {
      // ignore storage errors
    }
    this._syncMasterGain();
    if (this.muted) {
      this.stopDispatchBell();
      this._clearMonitorTimer();
      this._clearCoAlarmTimer();
    } else {
      this.play('click');
      if (this._monitorConfig && this.monitorEnabled) {
        this._scheduleNextBeat(350);
      }
      if (this._coAlarmActive) {
        this._scheduleNextCoAlarm(500);
      }
    }
    return this.muted;
  }

  setVolume(val) {
    const clamped = Math.max(0, Math.min(1, Number(val)));
    this.volume = Number.isFinite(clamped) ? clamped : 0.75;
    if (this.volume > 0 && this.muted) {
      this.muted = false;
      try {
        localStorage.setItem(MUTE_KEY, '0');
      } catch {
        // ignore
      }
    }
    try {
      localStorage.setItem(VOLUME_KEY, String(this.volume));
    } catch {
      // ignore
    }
    this._syncMasterGain();
    if (this.volume <= 0) {
      this._clearMonitorTimer();
      this._clearCoAlarmTimer();
    } else if (!this.muted) {
      if (this._monitorConfig && this.monitorEnabled && this._monitorTimer === null) {
        this._scheduleNextBeat(350);
      }
      if (this._coAlarmActive && this._coAlarmTimer === null) {
        this._scheduleNextCoAlarm(500);
      }
    }
    return this.volume;
  }

  toggleMonitor() {
    this.monitorEnabled = !this.monitorEnabled;
    try {
      localStorage.setItem(MONITOR_KEY, this.monitorEnabled ? '1' : '0');
    } catch {
      // ignore
    }
    if (!this.monitorEnabled) {
      this._clearMonitorTimer();
    } else if (!this.muted && this._monitorConfig) {
      this._scheduleNextBeat(280);
    }
    return this.monitorEnabled;
  }

  // ==================== 真實出勤廣播音檔（救護鈴.mp3） ====================
  playDispatchBell() {
    if (this.muted || this.volume <= 0) return;
    try {
      this.stopDispatchBell();
      if (!this.dispatchAudio) {
        this.dispatchAudio = new Audio(DISPATCH_BELL_URL);
        this.dispatchAudio.preload = 'auto';
      }
      this.dispatchAudio.volume = Math.max(0, Math.min(1, this.volume * DISPATCH_BELL_GAIN));
      this.dispatchAudio.currentTime = 0;
      const playPromise = this.dispatchAudio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          // 瀏覽器阻擋或檔案缺失時自動降級為合成派遣音
          this.play('dispatch');
        });
      }
    } catch {
      this.play('dispatch');
    }
  }

  stopDispatchBell() {
    if (!this.dispatchAudio) return;
    try {
      this.dispatchAudio.pause();
      this.dispatchAudio.currentTime = 0;
    } catch {
      // ignore
    }
  }

  // ==================== 基礎合成原語 ====================
  _tone(freq, startOffset, duration, type = 'sine', gainVal = 0.08, opts = {}) {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const attack = opts.attack ?? 0.012;

    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freq), now);
    if (opts.endFreq) {
      const targetFreq = Math.max(20, opts.endFreq);
      if (opts.linearRamp) {
        osc.frequency.linearRampToValueAtTime(targetFreq, now + duration);
      } else {
        osc.frequency.exponentialRampToValueAtTime(targetFreq, now + duration);
      }
    }

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainVal, now + Math.min(attack, duration * 0.45));
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    let lastNode = osc;
    if (opts.filterType) {
      const filter = ctx.createBiquadFilter();
      filter.type = opts.filterType;
      filter.frequency.setValueAtTime(opts.filterFreq || 1200, now);
      if (opts.filterQ) filter.Q.value = opts.filterQ;
      lastNode.connect(filter);
      lastNode = filter;
    }

    lastNode.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + duration + 0.03);
  }

  _noise(startOffset, duration, gainVal = 0.06, opts = {}) {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime + startOffset;
    const src = ctx.createBufferSource();
    src.buffer = this._getNoiseBuffer(ctx);
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = opts.filterType || 'bandpass';
    filter.frequency.setValueAtTime(Math.max(40, opts.freq || 1400), now);
    if (opts.endFreq) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(40, opts.endFreq), now + duration);
    }
    filter.Q.value = opts.Q ?? 1.4;

    const gain = ctx.createGain();
    const attack = opts.attack ?? 0.015;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainVal, now + Math.min(attack, duration * 0.45));
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + duration + 0.03);
  }

  _chord(freqs, startOffset, duration, type = 'triangle', gainVal = 0.06, stagger = 0) {
    freqs.forEach((f, idx) => {
      this._tone(f, startOffset + idx * stagger, duration, type, gainVal);
    });
  }

  // ==================== 情境化救護處置音效播放 ====================
  playSkillAction(skillId, result = {}) {
    if (this.muted || this.volume <= 0) return;

    if (result.color === '#DC2626') {
      this.play('warning');
    } else {
      const sfxName = SKILL_SFX_MAP[skillId] || 'action';
      this.play(sfxName);
    }

    if (result.roscTriggered) {
      const roscDelay = skillId === 'hpcpr' ? 1.15 : 0.44;
      this.play('rosc', roscDelay);
    }
    if (result.phaseChanged) {
      this.play('phase', 0.24);
    }
    if (result.deteriorated) {
      this.play('alarm', 0.36);
    }
  }

  play(name, offset = 0) {
    if (this.muted || this.volume <= 0) return;

    switch (name) {
      case 'click':
        this._tone(680, offset, 0.055, 'sine', 0.075, { endFreq: 760 });
        break;

      case 'action':
        this._tone(523.25, offset, 0.08, 'triangle', 0.09);
        this._tone(659.25, offset + 0.06, 0.12, 'triangle', 0.09);
        break;

      case 'locked':
        this._tone(215, offset, 0.085, 'sawtooth', 0.075, { filterType: 'lowpass', filterFreq: 760 });
        this._tone(175, offset + 0.08, 0.13, 'sawtooth', 0.075, { filterType: 'lowpass', filterFreq: 660 });
        break;

      case 'warning':
        this._tone(880, offset, 0.1, 'square', 0.065, { filterType: 'lowpass', filterFreq: 2200 });
        this._tone(600, offset + 0.11, 0.15, 'square', 0.07, { filterType: 'lowpass', filterFreq: 1800 });
        this._tone(440, offset + 0.25, 0.16, 'sawtooth', 0.06, { filterType: 'lowpass', filterFreq: 1200 });
        break;

      case 'alarm':
        // 回合惡化生理監視器高急迫三連警報
        this._tone(1046, offset, 0.09, 'square', 0.065, { filterType: 'lowpass', filterFreq: 2600 });
        this._tone(1046, offset + 0.12, 0.09, 'square', 0.065, { filterType: 'lowpass', filterFreq: 2600 });
        this._tone(1046, offset + 0.24, 0.12, 'square', 0.07, { filterType: 'lowpass', filterFreq: 2600 });
        this._tone(880, offset + 0.4, 0.16, 'triangle', 0.07);
        break;

      case 'dispatch':
        // 各關卡出發短版雙音派遣提示＋無線電靜噪
        this._noise(offset, 0.08, 0.06, { filterType: 'bandpass', freq: 1800, Q: 2.2 });
        this._tone(659.25, offset + 0.06, 0.16, 'triangle', 0.095);
        this._tone(880, offset + 0.22, 0.24, 'triangle', 0.1);
        this._tone(1318.5, offset + 0.22, 0.22, 'sine', 0.05);
        break;

      case 'radio':
        // 無線電通話靜噪 + Roger Beep
        this._noise(offset, 0.11, 0.08, { filterType: 'bandpass', freq: 1900, endFreq: 2400, Q: 2.8 });
        this._tone(1180, offset + 0.11, 0.065, 'sine', 0.085);
        this._tone(1520, offset + 0.175, 0.09, 'sine', 0.085);
        this._noise(offset + 0.25, 0.06, 0.055, { filterType: 'bandpass', freq: 1600, Q: 2.5 });
        break;

      case 'phone_md':
        // O1 線上醫療指導三方通話振鈴與接通
        this._tone(440, offset, 0.09, 'sine', 0.07);
        this._tone(480, offset, 0.09, 'sine', 0.06);
        this._tone(440, offset + 0.13, 0.09, 'sine', 0.07);
        this._tone(480, offset + 0.13, 0.09, 'sine', 0.06);
        this._tone(880, offset + 0.27, 0.13, 'triangle', 0.095);
        break;

      case 'ppe':
        // 手套彈聲 / 裝備穿戴雙脆響
        this._noise(offset, 0.045, 0.09, { filterType: 'bandpass', freq: 2400, endFreq: 900, Q: 1.5, attack: 0.004 });
        this._tone(340, offset + 0.02, 0.055, 'triangle', 0.085, { endFreq: 520 });
        this._noise(offset + 0.1, 0.04, 0.075, { filterType: 'bandpass', freq: 2800, endFreq: 1200, Q: 1.8, attack: 0.004 });
        this._tone(587.33, offset + 0.11, 0.09, 'triangle', 0.085);
        break;

      case 'assess':
        // 聽診器 / 理學評估柔和雙音
        this._tone(493.88, offset, 0.07, 'sine', 0.085);
        this._tone(659.25, offset + 0.07, 0.11, 'sine', 0.09);
        break;

      case 'monitor':
        // 醫療監測儀 / EKG / 血糖機清脆三連音
        this._tone(987.77, offset, 0.055, 'sine', 0.085, { attack: 0.005 });
        this._tone(987.77, offset + 0.09, 0.055, 'sine', 0.085, { attack: 0.005 });
        this._tone(1318.51, offset + 0.18, 0.11, 'sine', 0.09, { attack: 0.005 });
        break;

      case 'ultrasound':
        // 到院前超音波聲納掃描音
        this._tone(1480, offset, 0.14, 'sine', 0.085, { endFreq: 1120 });
        this._tone(1120, offset + 0.12, 0.2, 'sine', 0.07, { endFreq: 880 });
        break;

      case 'o2_flow':
        // 氧氣閥開啟＋柔和給氧氣流嘶聲
        this._tone(740, offset, 0.035, 'triangle', 0.07, { endFreq: 920 });
        this._noise(offset + 0.02, 0.34, 0.105, { filterType: 'bandpass', freq: 3400, endFreq: 2400, Q: 0.9, attack: 0.04 });
        break;

      case 'suction':
        // 口咽抽吸負壓氣泡聲
        this._noise(offset, 0.32, 0.105, { filterType: 'bandpass', freq: 950, endFreq: 520, Q: 3.2, attack: 0.02 });
        this._tone(260, offset + 0.04, 0.07, 'sine', 0.07, { endFreq: 420 });
        this._tone(310, offset + 0.14, 0.07, 'sine', 0.07, { endFreq: 200 });
        this._tone(280, offset + 0.23, 0.07, 'sine', 0.065, { endFreq: 460 });
        break;

      case 'airway_clear':
        // 呼吸道建立 / 異物排除 / ETCO2 波形確認
        this._noise(offset, 0.12, 0.075, { filterType: 'highpass', freq: 2200, Q: 1.0 });
        this._tone(587.33, offset + 0.1, 0.09, 'triangle', 0.09);
        this._tone(880, offset + 0.18, 0.14, 'triangle', 0.095);
        break;

      case 'cpr': {
        // 高品質 CPR 精準 110 BPM 節拍器（60 / 110 ≈ 0.545s/拍）＋ 中低頻壓胸衝擊聲，確保所有喇叭清晰可聞
        const beatSec = 60 / 110;
        for (let i = 0; i < 4; i += 1) {
          const t = offset + i * beatSec;
          const tickFreq = i === 0 ? 1046.5 : 880;
          // 1. 清晰 AED CPR 節拍器提示音
          this._tone(tickFreq, t, 0.055, 'triangle', i === 0 ? 0.095 : 0.085, { attack: 0.003 });
          // 2. 中低頻壓胸手感悶響（260 -> 115Hz，小型喇叭亦清楚可聞）
          this._tone(260, t, 0.095, 'sine', 0.095, { endFreq: 115, attack: 0.004 });
          this._noise(t, 0.032, 0.06, { filterType: 'bandpass', freq: 1100, Q: 1.5, attack: 0.002 });
        }
        break;
      }

      case 'mcpr': {
        // 機械 CPR（M-CPR）精準 110 BPM 液壓活塞節拍
        const beatSec = 60 / 110;
        for (let i = 0; i < 4; i += 1) {
          const t = offset + i * beatSec;
          this._tone(1280, t, 0.04, 'square', 0.055, { endFreq: 640, filterType: 'bandpass', filterFreq: 1300, attack: 0.002 });
          this._tone(280, t, 0.09, 'triangle', 0.095, { endFreq: 120, attack: 0.004 });
          this._noise(t, 0.035, 0.055, { filterType: 'bandpass', freq: 1600, Q: 1.8, attack: 0.002 });
        }
        break;
      }

      case 'defib':
        // AED / 手動去顫 / 同步整流：電容上升充電音 + 就緒 + 放電脆響
        this._tone(420, offset, 0.26, 'sawtooth', 0.07, {
          endFreq: 2100,
          filterType: 'bandpass',
          filterFreq: 1400,
          filterQ: 1.5,
        });
        this._tone(1980, offset + 0.27, 0.06, 'sine', 0.085, { attack: 0.004 });
        this._noise(offset + 0.34, 0.09, 0.115, { filterType: 'highpass', freq: 1100, Q: 0.8, attack: 0.002 });
        this._tone(190, offset + 0.34, 0.14, 'sine', 0.12, { endFreq: 52, attack: 0.003 });
        break;

      case 'pacing':
        // 經皮體外心臟節律器 TCP 脈衝
        this._tone(1100, offset, 0.04, 'square', 0.07, { filterType: 'bandpass', filterFreq: 1200 });
        this._tone(1100, offset + 0.14, 0.04, 'square', 0.07, { filterType: 'bandpass', filterFreq: 1200 });
        this._tone(1100, offset + 0.28, 0.04, 'square', 0.07, { filterType: 'bandpass', filterFreq: 1200 });
        break;

      case 'rosc':
        // ROSC 恢復自主循環：心跳回復「撲通」＋溫暖大九和弦慶祝
        this._tone(110, offset, 0.08, 'sine', 0.115, { endFreq: 58, attack: 0.005 });
        this._tone(95, offset + 0.11, 0.09, 'sine', 0.1, { endFreq: 50, attack: 0.005 });
        this._chord([523.25, 659.25, 783.99, 987.77, 1174.66], offset + 0.2, 0.38, 'triangle', 0.072, 0.055);
        break;

      case 'needle_release':
        // 張力性氣胸針刺減壓：銳利穿刺＋高壓氣體洩出嘶聲
        this._tone(1600, offset, 0.028, 'triangle', 0.085, { endFreq: 600, attack: 0.002 });
        this._noise(offset + 0.03, 0.42, 0.115, {
          filterType: 'bandpass',
          freq: 4600,
          endFreq: 1100,
          Q: 1.8,
          attack: 0.012,
        });
        this._tone(783.99, offset + 0.32, 0.16, 'sine', 0.08);
        break;

      case 'tourniquet':
        // 止血帶 / 骨盆帶 / 頸圈 / 護木：三段棘輪收緊咔嗒聲
        this._tone(820, offset, 0.035, 'square', 0.065, { endFreq: 540, filterType: 'bandpass', filterFreq: 1200 });
        this._tone(940, offset + 0.07, 0.035, 'square', 0.07, { endFreq: 620, filterType: 'bandpass', filterFreq: 1400 });
        this._tone(1120, offset + 0.14, 0.05, 'triangle', 0.09, { endFreq: 780 });
        break;

      case 'dressing':
        // 包紮 / 敷料 / 保暖：柔和布料摩擦＋穩定確認
        this._noise(offset, 0.14, 0.08, { filterType: 'bandpass', freq: 1700, endFreq: 1100, Q: 1.2 });
        this._tone(523.25, offset + 0.1, 0.09, 'sine', 0.085);
        this._tone(659.25, offset + 0.17, 0.11, 'sine', 0.085);
        break;

      case 'iv_drip':
        // 靜脈輸液 / 滴注：清脆水滴聲＋管路液體推注
        this._tone(920, offset, 0.055, 'sine', 0.085, { endFreq: 1380, attack: 0.004 });
        this._tone(1120, offset + 0.09, 0.06, 'sine', 0.085, { endFreq: 1580, attack: 0.004 });
        this._noise(offset + 0.15, 0.14, 0.06, { filterType: 'bandpass', freq: 2200, endFreq: 1400, Q: 2.0 });
        break;

      case 'injection':
        // 注射 / 自動注射筆 (EpiPen) / 給藥：清脆擊發咔嗒＋推藥音
        this._noise(offset, 0.03, 0.095, { filterType: 'highpass', freq: 1800, attack: 0.002 });
        this._tone(1320, offset, 0.04, 'triangle', 0.09, { endFreq: 640, attack: 0.003 });
        this._tone(740, offset + 0.07, 0.11, 'sine', 0.085, { endFreq: 980 });
        break;

      case 'siren':
        // 救護車滑音警鳴器（上車出發）
        this._tone(640, offset, 0.22, 'sine', 0.09, { endFreq: 920, linearRamp: true });
        this._tone(920, offset + 0.22, 0.22, 'sine', 0.09, { endFreq: 620, linearRamp: true });
        this._tone(620, offset + 0.44, 0.22, 'sine', 0.08, { endFreq: 880, linearRamp: true });
        this._tone(880, offset + 0.66, 0.2, 'sine', 0.065, { endFreq: 580, linearRamp: true });
        break;

      case 'police_siren': {
        // 警車快節奏高頻 Yelp 警報聲（與救護車慢速高低音明顯區隔）
        const step = 0.115;
        for (let i = 0; i < 4; i += 1) {
          const tUp = offset + i * step * 2;
          const tDn = tUp + step;
          const amp = i === 3 ? 0.055 : 0.078;
          this._tone(780, tUp, step, 'sawtooth', amp, {
            endFreq: 1480,
            linearRamp: true,
            filterType: 'bandpass',
            filterFreq: 1300,
            filterQ: 1.4,
            attack: 0.008,
          });
          this._tone(1480, tDn, step, 'sawtooth', amp * 0.92, {
            endFreq: 760,
            linearRamp: true,
            filterType: 'bandpass',
            filterFreq: 1200,
            filterQ: 1.4,
            attack: 0.008,
          });
        }
        break;
      }

      case 'co_alarm': {
        // 一氧化碳偵測器標準 T4 四連高頻急促壓電蜂鳴（3150Hz）
        for (let i = 0; i < 4; i += 1) {
          const t = offset + i * 0.145;
          this._tone(3150, t, 0.085, 'square', 0.042, {
            filterType: 'bandpass',
            filterFreq: 3150,
            filterQ: 3.0,
            attack: 0.004,
          });
          this._tone(3150, t, 0.085, 'sine', 0.032, { attack: 0.004 });
        }
        break;
      }

      case 'arrive':
        // 抵院警鳴器淡出＋急診自動門溫和提示音
        this._tone(760, offset, 0.18, 'sine', 0.07, { endFreq: 520, linearRamp: true });
        this._tone(659.25, offset + 0.22, 0.13, 'triangle', 0.095);
        this._tone(523.25, offset + 0.35, 0.2, 'triangle', 0.095);
        break;

      case 'triage_ok':
        // 檢傷掛牌正確／口令集合：清脆卡扣＋正向雙音
        this._noise(offset, 0.028, 0.08, { filterType: 'highpass', freq: 2000, attack: 0.002 });
        this._tone(659.25, offset + 0.03, 0.08, 'triangle', 0.09);
        this._tone(987.77, offset + 0.1, 0.13, 'triangle', 0.095);
        break;

      case 'triage_warn':
        // 檢傷掛牌誤判提示：卡扣＋柔和提醒雙音
        this._noise(offset, 0.028, 0.075, { filterType: 'highpass', freq: 1800, attack: 0.002 });
        this._tone(523.25, offset + 0.03, 0.09, 'triangle', 0.085);
        this._tone(415.3, offset + 0.12, 0.15, 'triangle', 0.085);
        break;

      case 'delivery':
        // 急產接生 / 新生兒照護：溫暖柔和搖籃和弦
        this._chord([523.25, 659.25, 783.99, 1046.5], offset, 0.32, 'sine', 0.075, 0.07);
        break;

      case 'phase':
        // 階段推進和弦
        this._chord([523.25, 659.25, 783.99], offset, 0.22, 'triangle', 0.085, 0.075);
        break;

      case 'complete':
        // 任務結算凱旋和弦
        this._tone(523.25, offset, 0.11, 'triangle', 0.09);
        this._tone(659.25, offset + 0.1, 0.11, 'triangle', 0.09);
        this._tone(783.99, offset + 0.2, 0.11, 'triangle', 0.09);
        this._chord([523.25, 783.99, 1046.5], offset + 0.31, 0.36, 'triangle', 0.085);
        break;

      default:
        this._tone(587.33, offset, 0.07, 'sine', 0.075);
        break;
    }
  }

  // ==================== 即時生理監視器心跳音 ====================
  updateVitalsMonitor(patient, phase) {
    const activePhases = phase === 'scene_care' || phase === 'ambulance';
    if (!patient || !activePhases) {
      this.stopVitalsMonitor();
      return;
    }

    const v = patient.vitals || {};
    const isOhca = (v.hr === 0 || (patient.statusFlags?.ohca && !patient.statusFlags?.rosc));
    const hr = Number(v.hr) || 0;
    const spo2 = Number(v.spo2) || 95;

    const nextConfig = { isOhca, hr, spo2 };
    const wasRunning = this._monitorTimer !== null;
    this._monitorConfig = nextConfig;

    if (this.muted || this.volume <= 0 || !this.monitorEnabled) {
      this._clearMonitorTimer();
      return;
    }

    if (!wasRunning) {
      this._scheduleNextBeat(450);
    }
  }

  stopVitalsMonitor() {
    this._monitorConfig = null;
    this._clearMonitorTimer();
  }

  _clearMonitorTimer() {
    if (this._monitorTimer !== null) {
      clearTimeout(this._monitorTimer);
      this._monitorTimer = null;
    }
  }

  _scheduleNextBeat(delayMs) {
    this._clearMonitorTimer();
    if (!this._monitorConfig || this.muted || this.volume <= 0 || !this.monitorEnabled) {
      return;
    }
    this._monitorTimer = setTimeout(() => {
      this._monitorTimer = null;
      this._emitMonitorPulse();
    }, delayMs);
  }

  _emitMonitorPulse() {
    const cfg = this._monitorConfig;
    if (!cfg || this.muted || this.volume <= 0 || !this.monitorEnabled) return;

    // 僅於 AudioContext 已在用戶互動後解鎖運行時播放，避免瀏覽器自動播放警告
    if (this.ctx && this.ctx.state === 'running') {
      if (cfg.isOhca || cfg.hr <= 0) {
        // OHCA：柔和低頻雙短警示（取代刺耳長鳴）
        this._tone(392, 0, 0.11, 'sine', 0.016, { attack: 0.01 });
        this._tone(392, 0.16, 0.11, 'sine', 0.016, { attack: 0.01 });
      } else {
        // 真實脈搏血氧監視器音高：SpO2 100% -> 980Hz，血氧下降則音高隨之降低
        const clampedSpo2 = Math.max(70, Math.min(100, cfg.spo2));
        const pitch = 440 + (clampedSpo2 - 70) * 18;
        this._tone(pitch, 0, 0.065, 'sine', 0.016, { attack: 0.006 });
      }
    }

    const nextInterval = cfg.isOhca || cfg.hr <= 0
      ? 2200
      : Math.max(360, Math.min(2000, Math.round(60000 / cfg.hr)));
    this._scheduleNextBeat(nextInterval);
  }

  // ==================== 現場環境警報（CO 一氧化碳偵測器） ====================
  updateSceneAlarm(state) {
    const shouldSoundCo =
      !!state &&
      state.scenario?.sceneTheme === 'co_apartment' &&
      !state.flags?.coEvacuated &&
      state.phase !== 'finished';

    if (!shouldSoundCo) {
      this.stopSceneAlarm();
      return;
    }

    const wasActive = this._coAlarmActive;
    this._coAlarmActive = true;

    if (this.muted || this.volume <= 0) {
      this._clearCoAlarmTimer();
      return;
    }

    if (!wasActive || this._coAlarmTimer === null) {
      // 剛進入 CO 室內現場時，於出勤短音後 550ms 立即響起偵測器警報
      this._scheduleNextCoAlarm(wasActive ? 4200 : 550);
    }
  }

  stopSceneAlarm() {
    this._coAlarmActive = false;
    this._clearCoAlarmTimer();
  }

  _clearCoAlarmTimer() {
    if (this._coAlarmTimer !== null) {
      clearTimeout(this._coAlarmTimer);
      this._coAlarmTimer = null;
    }
  }

  _scheduleNextCoAlarm(delayMs) {
    this._clearCoAlarmTimer();
    if (!this._coAlarmActive || this.muted || this.volume <= 0) return;
    this._coAlarmTimer = setTimeout(() => {
      this._coAlarmTimer = null;
      if (!this._coAlarmActive || this.muted || this.volume <= 0) return;
      if (this.ctx && this.ctx.state === 'running') {
        this.play('co_alarm');
      }
      this._scheduleNextCoAlarm(4200);
    }, delayMs);
  }
}

export const soundManager = new SoundManager();
