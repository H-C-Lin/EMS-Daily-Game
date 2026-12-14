/**
 * 《救護小日常》2D 橫向日系 Q 版向量插畫 Canvas 渲染引擎
 * 支援高 DPI 自適應縮放、內外科/車內/急診動態佈景、雙 EMT 與多患者動畫與點擊選取
 */

const LOGICAL_W = 960;
const LOGICAL_H = 380;

const TRIAGE_COLORS = {
  red: { bg: '#E63946', text: '#FFFFFF', label: '重傷(紅)' },
  yellow: { bg: '#F4B400', text: '#1E293B', label: '中傷(黃)' },
  green: { bg: '#2A9D8F', text: '#FFFFFF', label: '輕傷(綠)' },
  black: { bg: '#1E293B', text: '#FFFFFF', label: '瀕死(黑)' },
};

export class SceneRenderer {
  constructor(canvas, onSelectPatient, onSelectEmt) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onSelectPatient = onSelectPatient;
    this.onSelectEmt = onSelectEmt;
    this.state = null;
    this.tick = 0;
    this.rafId = null;
    this.bubbles = []; // { x, y, text, color, ttl }
    this.patientHitboxes = [];
    this.emtHitboxes = [];
    this.emtVisualX = [170, 265];
    this.emtTargetX = [170, 265];

    this._bindEvents();
    this._resize();
  }

  _bindEvents() {
    this._onResize = () => this._resize();
    window.addEventListener('resize', this._onResize);
    window.addEventListener('orientationchange', this._onResize);
    if (typeof ResizeObserver !== 'undefined' && this.canvas.parentElement) {
      this._resizeObserver = new ResizeObserver(() => this._resize());
      this._resizeObserver.observe(this.canvas.parentElement);
    }

    this.canvas.addEventListener('click', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const scaleX = LOGICAL_W / rect.width;
      const scaleY = LOGICAL_H / rect.height;
      const cx = (e.clientX - rect.left) * scaleX;
      const cy = (e.clientY - rect.top) * scaleY;
      const pad = rect.width <= 680 ? 14 : 0;

      if (this.onSelectEmt && this.emtHitboxes.length) {
        let bestEmt = null;
        let bestDist = Infinity;
        for (let i = this.emtHitboxes.length - 1; i >= 0; i--) {
          const box = this.emtHitboxes[i];
          if (cx >= box.x - pad && cx <= box.x + box.w + pad && cy >= box.y - pad && cy <= box.y + box.h + pad) {
            if (pad === 0) {
              this.onSelectEmt(box.index);
              return;
            }
            const dist = Math.hypot(cx - (box.x + box.w / 2), cy - (box.y + box.h / 2));
            if (dist < bestDist) {
              bestDist = dist;
              bestEmt = box.index;
            }
          }
        }
        if (bestEmt !== null) {
          this.onSelectEmt(bestEmt);
          return;
        }
      }

      if (this.onSelectPatient && this.patientHitboxes.length) {
        let bestPatient = null;
        let bestDist = Infinity;
        for (const box of this.patientHitboxes) {
          if (cx >= box.x - pad && cx <= box.x + box.w + pad && cy >= box.y - pad && cy <= box.y + box.h + pad) {
            if (pad === 0) {
              this.onSelectPatient(box.id);
              return;
            }
            const dist = Math.hypot(cx - (box.x + box.w / 2), cy - (box.y + box.h / 2));
            if (dist < bestDist) {
              bestDist = dist;
              bestPatient = box.id;
            }
          }
        }
        if (bestPatient !== null) {
          this.onSelectPatient(bestPatient);
          return;
        }
      }
    });
  }

  _resize() {
    const parent = this.canvas.parentElement;
    if (!parent || parent.classList.contains('is-collapsed')) return;
    const width = parent.clientWidth;
    if (!width) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const height = Math.round(width * (LOGICAL_H / LOGICAL_W));
    this.canvas.style.width = '100%';
    this.canvas.style.height = `${height}px`;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.ctx.setTransform((this.canvas.width / LOGICAL_W), 0, 0, (this.canvas.height / LOGICAL_H), 0, 0);
  }

  setState(state) {
    this.state = state;
    this._resize();
  }

  triggerActionEffect(emtIndex, targetPatientIndex, text, color = '#1D6FA5') {
    const pPos = this._getPatientPosition(targetPatientIndex, this.state?.patients?.length || 1);
    const destX = Math.max(120, Math.min(LOGICAL_W - 120, pPos.x - 55 + emtIndex * 32));
    this.emtTargetX[emtIndex] = destX;
    this.bubbles.push({
      x: pPos.x,
      y: pPos.y - 78 - emtIndex * 26,
      text,
      color,
      ttl: 120,
    });
  }

  start() {
    if (this.rafId) return;
    const loop = () => {
      this.tick += 1;
      this._render();
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this._onResize) {
      window.removeEventListener('resize', this._onResize);
      window.removeEventListener('orientationchange', this._onResize);
    }
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
  }

  _getPatientPosition(index, total) {
    if (this.state?.phase === 'ambulance') {
      return { x: 560, y: 248 };
    }
    if (this.state?.phase === 'hospital') {
      return { x: 500, y: 268 };
    }
    if (total === 1) {
      return { x: 640, y: 282 };
    }
    if (total === 2) {
      return index === 0 ? { x: 540, y: 282 } : { x: 745, y: 288 };
    }
    // 5 patients (MCI triage)
    const startX = 365;
    const step = 128;
    return { x: startX + index * step, y: 286 };
  }

  _render() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, LOGICAL_W, LOGICAL_H);
    if (!this.state) return;

    // 1. 決定目前佈景
    let theme = this.state.scenario.sceneTheme;
    if (this.state.phase === 'ambulance') theme = 'ambulance';
    else if (this.state.phase === 'hospital') theme = 'hospital';
    else if (theme === 'co_apartment' && this.state.flags.coEvacuated) theme = 'co_outdoor';

    this._drawBackdrop(ctx, theme);

    // 2. 平滑更新 EMT 位置
    for (let i = 0; i < 2; i++) {
      if (this.state.phase === 'scene_safety') {
        this.emtTargetX[i] = 140 + i * 95;
      } else if (this.state.phase === 'ambulance') {
        this.emtTargetX[i] = 310 + i * 95;
      } else if (this.state.phase === 'hospital') {
        this.emtTargetX[i] = 260 + i * 95;
      }
      this.emtVisualX[i] += (this.emtTargetX[i] - this.emtVisualX[i]) * 0.1;
    }

    // 3. 繪製患者並記錄點擊範圍
    this.patientHitboxes = [];
    const patients = this.state.patients || [];
    patients.forEach((p, idx) => {
      const pos = this._getPatientPosition(idx, patients.length);
      const isSelected = p.id === this.state.selectedPatientId;
      this._drawPatient(ctx, p, pos.x, pos.y, isSelected, patients.length > 2);
      this.patientHitboxes.push({
        id: p.id,
        x: pos.x - 56,
        y: pos.y - 88,
        w: 112,
        h: 112,
      });
    });

    // 4. 繪製兩位救護技術員 (EMT-A, EMT-B) 並記錄點擊範圍
    this.emtHitboxes = [];
    const emts = this.state.team || [];
    emts.forEach((emt, idx) => {
      const y = this.state.phase === 'ambulance' ? 286 : 292;
      const x = this.emtVisualX[idx];
      this._drawEMT(ctx, emt, x, y, idx);
      this.emtHitboxes.push({
        index: idx,
        x: x - 38,
        y: y - 100,
        w: 76,
        h: 142,
      });
    });

    // 5. 若為急診交接，繪製急診護理師
    if (this.state.phase === 'hospital') {
      this._drawERNurse(ctx, 790, 290);
    }

    // 6. 繪製浮動動作提示氣泡
    this.bubbles = this.bubbles.filter((b) => b.ttl > 0);
    for (const b of this.bubbles) {
      b.ttl -= 1;
      b.y -= 0.25;
      const alpha = Math.min(1, b.ttl / 25);
      ctx.save();
      ctx.globalAlpha = alpha;
      this._drawSpeechPill(ctx, b.x, b.y, b.text, b.color);
      ctx.restore();
    }

    // 7. 頂部階段與場景小標籤
    this._drawStageBadge(ctx);
  }

  _drawBackdrop(ctx, theme) {
    // 預設暖色天空/牆面
    switch (theme) {
      case 'living_room':
        this._bgLivingRoom(ctx);
        break;
      case 'office':
        this._bgOffice(ctx);
        break;
      case 'park':
        this._bgPark(ctx);
        break;
      case 'intersection':
        this._bgIntersection(ctx);
        break;
      case 'construction':
        this._bgConstruction(ctx);
        break;
      case 'earthquake':
        this._bgEarthquake(ctx);
        break;
      case 'co_apartment':
        this._bgCOApartment(ctx);
        break;
      case 'co_outdoor':
        this._bgPark(ctx, true);
        break;
      case 'mci_highway':
        this._bgMCIHighway(ctx);
        break;
      case 'mountain_trail':
        this._bgMountainTrail(ctx);
        break;
      case 'factory':
        this._bgFactory(ctx);
        break;
      case 'kitchen':
        this._bgKitchen(ctx);
        break;
      case 'fire_scene':
        this._bgFireScene(ctx);
        break;
      case 'waterfront':
        this._bgWaterfront(ctx);
        break;
      case 'mrt_station':
        this._bgMRTStation(ctx);
        break;
      case 'ambulance':
        this._bgAmbulance(ctx);
        break;
      case 'hospital':
        this._bgHospital(ctx);
        break;
      default:
        this._bgPark(ctx);
    }
  }

  _drawTaipei101(ctx, x, baseY, scale = 1) {
    ctx.save();
    ctx.translate(x, baseY);
    ctx.scale(scale, scale);
    ctx.fillStyle = '#7FB3C8';
    // 基座
    ctx.fillRect(-16, -24, 32, 24);
    // 八節竹節
    for (let i = 0; i < 6; i++) {
      const y = -38 - i * 15;
      ctx.beginPath();
      ctx.moveTo(-14, y + 14);
      ctx.lineTo(-17, y);
      ctx.lineTo(17, y);
      ctx.lineTo(14, y + 14);
      ctx.closePath();
      ctx.fill();
    }
    // 塔尖
    ctx.fillRect(-6, -142, 12, 16);
    ctx.fillRect(-2, -165, 4, 24);
    ctx.restore();
  }

  _bgLivingRoom(ctx) {
    // 牆面與木地板
    ctx.fillStyle = '#FFF6E8';
    ctx.fillRect(0, 0, LOGICAL_W, 255);
    ctx.fillStyle = '#EBD3B3';
    ctx.fillRect(0, 255, LOGICAL_W, 125);
    ctx.fillStyle = '#D7B992';
    ctx.fillRect(0, 255, LOGICAL_W, 6);

    // 窗戶與台北 101 窗景
    ctx.fillStyle = '#CBEAF8';
    ctx.fillRect(85, 55, 190, 120);
    this._drawTaipei101(ctx, 210, 175, 0.55);
    ctx.strokeStyle = '#9C7A54';
    ctx.lineWidth = 6;
    ctx.strokeRect(85, 55, 190, 120);
    ctx.beginPath();
    ctx.moveTo(180, 55);
    ctx.lineTo(180, 175);
    ctx.stroke();

    // 溫馨沙發
    this._roundRect(ctx, 430, 165, 250, 92, 16, '#88B49B', '#3E5C4E', 3);
    this._roundRect(ctx, 415, 200, 32, 60, 10, '#73A287', '#3E5C4E', 3);
    this._roundRect(ctx, 665, 200, 32, 60, 10, '#73A287', '#3E5C4E', 3);

    // 電視櫃與盆栽
    this._roundRect(ctx, 760, 195, 130, 62, 8, '#B8895A', '#5C4028', 2.5);
    this._roundRect(ctx, 780, 120, 90, 62, 6, '#334155', '#1E293B', 3);
    // 地毯
    ctx.fillStyle = '#F7DFC2';
    ctx.beginPath();
    ctx.ellipse(610, 310, 190, 36, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  _bgOffice(ctx) {
    ctx.fillStyle = '#EEF5FA';
    ctx.fillRect(0, 0, LOGICAL_W, 255);
    ctx.fillStyle = '#CBD5E1';
    ctx.fillRect(0, 255, LOGICAL_W, 125);

    // 大片落地窗與台北 101
    ctx.fillStyle = '#D4EEFC';
    ctx.fillRect(60, 38, 340, 170);
    this._drawTaipei101(ctx, 280, 208, 0.85);
    ctx.fillStyle = '#A8C5DA';
    ctx.fillRect(90, 130, 48, 78);
    ctx.fillRect(150, 105, 58, 103);
    ctx.strokeStyle = '#64748B';
    ctx.lineWidth = 4;
    ctx.strokeRect(60, 38, 340, 170);

    // 茶水間櫃台與咖啡機
    this._roundRect(ctx, 470, 175, 260, 82, 8, '#F8FAFC', '#64748B', 2.5);
    this._roundRect(ctx, 510, 130, 52, 45, 6, '#475569', '#1E293B', 2);
    this._roundRect(ctx, 780, 115, 72, 142, 8, '#E2E8F0', '#64748B', 2.5); // 飲水機
    ctx.fillStyle = '#38BDF8';
    ctx.fillRect(796, 126, 40, 34);
  }

  _bgPark(ctx, isOutdoorEvac = false) {
    // 天空
    const grad = ctx.createLinearGradient(0, 0, 0, 230);
    grad.addColorStop(0, '#BAE6FD');
    grad.addColorStop(1, '#F0F9FF');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, LOGICAL_W, 235);

    // 雲朵
    ctx.fillStyle = '#FFFFFF';
    this._drawCloud(ctx, 140 + ((this.tick * 0.15) % 850), 68, 1);
    this._drawCloud(ctx, 520 + ((this.tick * 0.1) % 500), 52, 0.85);

    // 遠景台北 101 與綠山
    ctx.fillStyle = '#99D5B6';
    ctx.beginPath();
    ctx.arc(250, 240, 160, Math.PI, 0);
    ctx.arc(680, 240, 200, Math.PI, 0);
    ctx.fill();
    this._drawTaipei101(ctx, 470, 235, 0.72);

    // 草地與步道
    ctx.fillStyle = '#7ED09E';
    ctx.fillRect(0, 225, LOGICAL_W, 45);
    ctx.fillStyle = '#E5D7C4';
    ctx.fillRect(0, 265, LOGICAL_W, 115);

    // 公園長椅與樹
    this._drawTree(ctx, 110, 230);
    this._drawTree(ctx, 840, 230);
    this._roundRect(ctx, 560, 208, 155, 42, 6, '#B98354', '#5C4028', 2.5);
    ctx.fillStyle = '#5C4028';
    ctx.fillRect(575, 250, 10, 22);
    ctx.fillRect(690, 250, 10, 22);

    if (isOutdoorEvac) {
      this._drawSpeechPill(ctx, 480, 72, '💨 戶外通風安全區（已遠離 CO 毒氣）', '#2A9D8F');
    }
  }

  _bgIntersection(ctx) {
    // 都市天空
    ctx.fillStyle = '#D8EEFA';
    ctx.fillRect(0, 0, LOGICAL_W, 235);

    // 背景大樓與 101
    ctx.fillStyle = '#CBD5E1';
    ctx.fillRect(40, 95, 110, 140);
    ctx.fillRect(170, 120, 90, 115);
    ctx.fillRect(720, 80, 130, 155);
    this._drawTaipei101(ctx, 590, 235, 0.78);

    // 人行道與柏油路面
    ctx.fillStyle = '#E2E8F0';
    ctx.fillRect(0, 225, LOGICAL_W, 30);
    ctx.fillStyle = '#475569';
    ctx.fillRect(0, 255, LOGICAL_W, 125);

    // 斑馬線
    ctx.fillStyle = '#F8FAFC';
    for (let i = 0; i < 6; i++) {
      ctx.fillRect(360 + i * 48, 275, 26, 78);
    }

    // 紅綠燈
    ctx.fillStyle = '#334155';
    ctx.fillRect(285, 85, 10, 145);
    this._roundRect(ctx, 274, 70, 32, 66, 6, '#1E293B', '#0F172A', 2);
    ctx.fillStyle = '#EF4444';
    ctx.beginPath();
    ctx.arc(290, 88, 7, 0, Math.PI * 2);
    ctx.fill();

    // 倒地機車剪影
    ctx.save();
    ctx.translate(770, 286);
    ctx.rotate(-0.35);
    this._roundRect(ctx, -38, -20, 74, 28, 10, '#3B82F6', '#1E3A8A', 2.5);
    ctx.fillStyle = '#1E293B';
    ctx.beginPath();
    ctx.arc(-26, 12, 13, 0, Math.PI * 2);
    ctx.arc(26, 12, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 若已擺放三角錐則繪製於上游左側
    if (this.state?.flags?.conesPlaced) {
      this._drawCone(ctx, 55, 310);
      this._drawCone(ctx, 95, 328);
    }
  }

  _bgConstruction(ctx) {
    ctx.fillStyle = '#E0F2FE';
    ctx.fillRect(0, 0, LOGICAL_W, 240);
    // 遠景塔吊
    ctx.strokeStyle = '#D97706';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(150, 240);
    ctx.lineTo(150, 50);
    ctx.lineTo(360, 50);
    ctx.stroke();

    // 鷹架結構
    ctx.strokeStyle = '#64748B';
    ctx.lineWidth = 5;
    for (let x = 520; x <= 840; x += 80) {
      ctx.beginPath();
      ctx.moveTo(x, 40);
      ctx.lineTo(x, 255);
      ctx.stroke();
    }
    for (let y = 90; y <= 210; y += 60) {
      ctx.beginPath();
      ctx.moveTo(510, y);
      ctx.lineTo(850, y);
      ctx.stroke();
    }

    // 黃黑工地圍籬與砂石地面
    ctx.fillStyle = '#D6C4A8';
    ctx.fillRect(0, 245, LOGICAL_W, 135);
    ctx.fillStyle = '#FACC15';
    ctx.fillRect(0, 232, LOGICAL_W, 16);
    ctx.fillStyle = '#1E293B';
    for (let x = 0; x < LOGICAL_W; x += 36) {
      ctx.fillRect(x, 232, 18, 16);
    }
  }

  _bgEarthquake(ctx) {
    // 黃昏塵霧天空
    const grad = ctx.createLinearGradient(0, 0, 0, 245);
    grad.addColorStop(0, '#D6CFC7');
    grad.addColorStop(1, '#EFE8DF');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, LOGICAL_W, 245);

    // 傾斜受損建物
    ctx.save();
    ctx.translate(720, 245);
    ctx.rotate(0.08);
    this._roundRect(ctx, -110, -180, 180, 185, 6, '#94A3B8', '#475569', 3);
    ctx.restore();

    // 瓦礫堆與碎石地面
    ctx.fillStyle = '#B8AFA6';
    ctx.fillRect(0, 245, LOGICAL_W, 135);
    ctx.fillStyle = '#78716C';
    ctx.beginPath();
    ctx.moveTo(520, 260);
    ctx.lineTo(620, 195);
    ctx.lineTo(740, 210);
    ctx.lineTo(860, 260);
    ctx.closePath();
    ctx.fill();
  }

  _bgCOApartment(ctx) {
    this._bgLivingRoom(ctx);
    // 室內熱水器（窗邊）
    this._roundRect(ctx, 305, 85, 58, 86, 8, '#E2E8F0', '#475569', 2.5);
    ctx.fillStyle = '#94A3B8';
    ctx.fillRect(326, 62, 16, 23);

    // 微微灰霧感表示通風不良
    ctx.fillStyle = 'rgba(100, 116, 139, 0.18)';
    ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

    // 閃爍紅色 CO 偵測器警報
    const pulse = Math.sin(this.tick * 0.2) > 0;
    this._roundRect(ctx, 390, 56, 132, 34, 10, pulse ? '#EF4444' : '#991B1B', '#7F1D1D', 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 13px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('⚠️ CO 偵測警報!', 456, 78);
  }

  _bgMCIHighway(ctx) {
    ctx.fillStyle = '#CFEBF9';
    ctx.fillRect(0, 0, LOGICAL_W, 215);
    this._drawTaipei101(ctx, 180, 215, 0.75);
    ctx.fillStyle = '#CBD5E1';
    ctx.fillRect(0, 215, LOGICAL_W, 26);
    ctx.fillStyle = '#475569';
    ctx.fillRect(0, 241, LOGICAL_W, 139);

    // 白色車道線
    ctx.fillStyle = '#F8FAFC';
    for (let x = 20; x < LOGICAL_W; x += 90) {
      ctx.fillRect(x, 305, 48, 6);
    }

    // 受損公車剪影
    this._roundRect(ctx, 690, 145, 220, 88, 12, '#60A5FA', '#1E3A8A', 3);
    ctx.fillStyle = '#DBEAFE';
    ctx.fillRect(710, 162, 180, 32);

    // 檢傷分區小旗幟
    const flags = [
      { x: 40, c: '#E63946', t: '紅' },
      { x: 82, c: '#F4B400', t: '黃' },
      { x: 124, c: '#2A9D8F', t: '綠' },
      { x: 166, c: '#1E293B', t: '黑' },
    ];
    for (const f of flags) {
      ctx.fillStyle = f.c;
      this._roundRect(ctx, f.x, 182, 34, 24, 6, f.c, '#FFFFFF', 2);
      ctx.fillStyle = f.c === '#F4B400' ? '#1E293B' : '#FFFFFF';
      ctx.font = 'bold 12px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(f.t, f.x + 17, 198);
    }
    if (this.state?.flags?.conesPlaced) {
      this._drawCone(ctx, 35, 325);
      this._drawCone(ctx, 75, 340);
    }
  }

  _bgMountainTrail(ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, 235);
    grad.addColorStop(0, '#A7F3D0');
    grad.addColorStop(1, '#ECFDF5');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, LOGICAL_W, 240);

    // 層疊山巒
    ctx.fillStyle = '#6EE7B7';
    ctx.beginPath();
    ctx.moveTo(0, 240);
    ctx.lineTo(180, 100);
    ctx.lineTo(380, 240);
    ctx.lineTo(620, 85);
    ctx.lineTo(960, 240);
    ctx.closePath();
    ctx.fill();

    // 山林步道與石階
    ctx.fillStyle = '#4ADE80';
    ctx.fillRect(0, 225, LOGICAL_W, 38);
    ctx.fillStyle = '#D6C4A8';
    ctx.fillRect(0, 260, LOGICAL_W, 120);

    // 步道木樁與樹木
    this._drawTree(ctx, 130, 235);
    this._drawTree(ctx, 320, 228);
    this._drawTree(ctx, 790, 235);
    this._roundRect(ctx, 430, 196, 84, 34, 6, '#92400E', '#451A03', 2);
    ctx.fillStyle = '#FEF3C7';
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('登山步道', 472, 217);
  }

  _bgFactory(ctx) {
    ctx.fillStyle = '#E2E8F0';
    ctx.fillRect(0, 0, LOGICAL_W, 255);
    ctx.fillStyle = '#94A3B8';
    ctx.fillRect(0, 255, LOGICAL_W, 125);

    // 工廠高窗
    ctx.fillStyle = '#BAE6FD';
    for (let x = 70; x <= 420; x += 120) {
      ctx.fillRect(x, 45, 90, 62);
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 3;
      ctx.strokeRect(x, 45, 90, 62);
    }

    // 工業機台剪影
    this._roundRect(ctx, 640, 120, 220, 136, 10, '#64748B', '#1E293B', 3);
    this._roundRect(ctx, 670, 145, 95, 50, 6, '#334155', '#0F172A', 2);
    ctx.fillStyle = '#FACC15';
    ctx.fillRect(0, 248, LOGICAL_W, 10);
    ctx.fillStyle = '#1E293B';
    for (let x = 0; x < LOGICAL_W; x += 40) {
      ctx.fillRect(x, 248, 20, 10);
    }
  }

  _bgKitchen(ctx) {
    ctx.fillStyle = '#FFFBEB';
    ctx.fillRect(0, 0, LOGICAL_W, 255);
    ctx.fillStyle = '#E5E7EB';
    ctx.fillRect(0, 255, LOGICAL_W, 125);

    // 不鏽鋼抽油煙機與爐台
    this._roundRect(ctx, 520, 40, 280, 65, 6, '#CBD5E1', '#475569', 2.5);
    this._roundRect(ctx, 500, 175, 320, 82, 8, '#94A3B8', '#334155', 2.5);
    this._roundRect(ctx, 110, 85, 220, 168, 8, '#F1F5F9', '#64748B', 2.5);
    ctx.fillStyle = '#EF4444';
    ctx.font = 'bold 12px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('🔥 廚房作業區（已關火）', 660, 140);
  }

  _bgFireScene(ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, 240);
    grad.addColorStop(0, '#94A3B8');
    grad.addColorStop(1, '#FED7AA');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, LOGICAL_W, 245);

    // 遠方火場建物與濃煙
    this._roundRect(ctx, 660, 80, 210, 168, 6, '#475569', '#1E293B', 3);
    ctx.fillStyle = 'rgba(71, 85, 105, 0.45)';
    this._drawCloud(ctx, 700, 62, 1.4);
    this._drawCloud(ctx, 760, 48, 1.2);
    // 橘紅火光窗戶
    const glow = Math.sin(this.tick * 0.25) > 0 ? '#F97316' : '#EF4444';
    ctx.fillStyle = glow;
    ctx.fillRect(700, 130, 42, 42);
    ctx.fillRect(775, 130, 42, 42);

    // 路面與消防安全集結區
    ctx.fillStyle = '#475569';
    ctx.fillRect(0, 245, LOGICAL_W, 135);
    if (this.state?.flags?.fireStaged) {
      this._drawSpeechPill(ctx, 480, 68, '🚒 救護車安全集結區（已規劃送醫動線）', '#2A9D8F');
    }
  }

  _bgWaterfront(ctx) {
    ctx.fillStyle = '#E0F2FE';
    ctx.fillRect(0, 0, LOGICAL_W, 195);
    // 泳池水面
    ctx.fillStyle = '#38BDF8';
    ctx.fillRect(0, 195, LOGICAL_W, 65);
    ctx.strokeStyle = '#E0F2FE';
    ctx.lineWidth = 2;
    for (let x = 20; x < LOGICAL_W; x += 90) {
      const waveOffset = Math.sin(this.tick * 0.08 + x) * 4;
      ctx.beginPath();
      ctx.moveTo(x, 225 + waveOffset);
      ctx.lineTo(x + 42, 225 + waveOffset);
      ctx.stroke();
    }
    // 池畔磁磚地面
    ctx.fillStyle = '#F1F5F9';
    ctx.fillRect(0, 255, LOGICAL_W, 125);
    // 救生圈
    ctx.strokeStyle = '#EF4444';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(820, 155, 22, 0, Math.PI * 2);
    ctx.stroke();
  }

  _bgMRTStation(ctx) {
    ctx.fillStyle = '#F1F5F9';
    ctx.fillRect(0, 0, LOGICAL_W, 255);
    ctx.fillStyle = '#CBD5E1';
    ctx.fillRect(0, 255, LOGICAL_W, 125);

    // 台北捷運看板
    this._roundRect(ctx, 310, 44, 340, 46, 10, '#0284C7', '#0369A1', 3);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 17px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('🚇 台北捷運站大廳', 480, 73);

    // 閘門剪影
    for (let x = 140; x <= 780; x += 160) {
      this._roundRect(ctx, x, 175, 44, 80, 6, '#94A3B8', '#475569', 2);
    }

    // CBRNE 煙霧 / 上風隔離提示
    if (this.state?.scenario?.id === 'S-10') {
      if (!this.state.flags?.cbrneIsolated) {
        ctx.fillStyle = 'rgba(132, 204, 22, 0.16)';
        ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
        this._drawSpeechPill(ctx, 480, 112, '☣️ 疑似不明氣體煙霧！請先執行 RAIN 上風上坡隔離', '#DC2626');
      } else {
        this._drawSpeechPill(ctx, 480, 112, '✅ 已完成 CBRNE RAIN 上風上坡隔離管制', '#2A9D8F');
      }
    }
  }

  _bgAmbulance(ctx) {
    // 救護車醫療艙內壁
    ctx.fillStyle = '#F1F5F9';
    ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
    ctx.fillStyle = '#CBD5E1';
    ctx.fillRect(0, 300, LOGICAL_W, 80);

    // 車窗與移動中的台北街景
    ctx.save();
    ctx.beginPath();
    ctx.rect(120, 46, 360, 118);
    ctx.clip();
    ctx.fillStyle = '#BAE6FD';
    ctx.fillRect(120, 46, 360, 118);
    const offset = (this.tick * 2.5) % 420;
    ctx.fillStyle = '#94A3B8';
    ctx.fillRect(460 - offset, 95, 50, 70);
    ctx.fillRect(320 - offset, 80, 60, 85);
    this._drawTaipei101(ctx, 560 - offset, 164, 0.48);
    ctx.restore();
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 6;
    ctx.strokeRect(120, 46, 360, 118);

    // 醫療艙器材櫃與生理監視器
    this._roundRect(ctx, 540, 46, 200, 115, 10, '#1E293B', '#475569', 3);
    // 即時動態心電圖波線
    ctx.strokeStyle = '#22C55E';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    for (let x = 0; x < 176; x += 4) {
      const phase = (x + this.tick * 3) % 44;
      let dy = 0;
      if (phase === 20) dy = -22;
      else if (phase === 24) dy = 12;
      else if (phase === 32) dy = -8;
      if (x === 0) ctx.moveTo(552 + x, 104 + dy);
      else ctx.lineTo(552 + x, 104 + dy);
    }
    ctx.stroke();

    // 氧氣牆座與紅色閃燈條
    const sirenRed = Math.sin(this.tick * 0.25) > 0;
    ctx.fillStyle = sirenRed ? '#EF4444' : '#3B82F6';
    ctx.fillRect(0, 0, LOGICAL_W, 10);

    // 擔架床底座
    this._roundRect(ctx, 430, 260, 280, 28, 8, '#E63946', '#991B1B', 2.5);
    ctx.fillStyle = '#64748B';
    ctx.fillRect(465, 288, 12, 34);
    ctx.fillRect(660, 288, 12, 34);
  }

  _bgHospital(ctx) {
    ctx.fillStyle = '#F0FDF4';
    ctx.fillRect(0, 0, LOGICAL_W, 255);
    ctx.fillStyle = '#E2E8F0';
    ctx.fillRect(0, 255, LOGICAL_W, 125);

    // 急診室標誌
    this._roundRect(ctx, 355, 36, 250, 54, 12, '#FFFFFF', '#E63946', 3);
    ctx.fillStyle = '#E63946';
    ctx.font = 'bold 22px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('✚ 急診檢傷交接站', 480, 71);

    // 檢傷櫃檯
    this._roundRect(ctx, 710, 195, 190, 95, 10, '#FFFFFF', '#0EA5E9', 3);
    ctx.fillStyle = '#0284C7';
    ctx.font = 'bold 14px sans-serif';
    ctx.fillText('ISBAR 交接櫃檯', 805, 245);
  }

  _drawEMT(ctx, emt, x, y, idx) {
    const bob = Math.sin(this.tick * 0.08 + idx * 1.5) * 2.5;
    const baseY = y + bob;
    const isActive = this.state.activeEmtIndex === idx;
    const flags = this.state.flags || {};

    ctx.save();
    // 選中光環與上方浮動指示箭頭
    if (isActive) {
      ctx.fillStyle = 'rgba(29, 111, 165, 0.24)';
      ctx.strokeStyle = '#1D6FA5';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(x, y + 36, 38, 12, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      const arrowY = baseY - 104 + Math.sin(this.tick * 0.16) * 2.5;
      ctx.fillStyle = '#1D6FA5';
      ctx.beginPath();
      ctx.moveTo(x, arrowY + 7);
      ctx.lineTo(x - 6, arrowY);
      ctx.lineTo(x + 6, arrowY);
      ctx.closePath();
      ctx.fill();
    }

    // 身體（臺北市消防救護紅/深藍制服）
    this._roundRect(ctx, x - 20, baseY - 22, 40, 44, 12, '#DC2626', '#1E293B', 2.5);
    // 反光背心覆蓋
    if (flags.traumaPPE) {
      this._roundRect(ctx, x - 19, baseY - 20, 38, 36, 8, '#A3E635', '#365314', 2);
      ctx.fillStyle = '#E2E8F0';
      ctx.fillRect(x - 18, baseY - 4, 36, 6);
    }
    // 褲子與腳
    ctx.fillStyle = '#1E3A8A';
    ctx.fillRect(x - 15, baseY + 18, 12, 18);
    ctx.fillRect(x + 3, baseY + 18, 12, 18);

    // 頭部 (Q版大頭)
    ctx.fillStyle = '#FDE2C8';
    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(x, baseY - 44, 23, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // 頭髮
    ctx.fillStyle = idx === 0 ? '#1E293B' : '#4B3621';
    ctx.beginPath();
    ctx.arc(x, baseY - 49, 23, Math.PI, 0);
    ctx.fill();

    // 眼睛與腮紅
    ctx.fillStyle = '#1E293B';
    ctx.beginPath();
    ctx.arc(x - 7, baseY - 43, 2.5, 0, Math.PI * 2);
    ctx.arc(x + 7, baseY - 43, 2.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#FCA5A5';
    ctx.beginPath();
    ctx.arc(x - 13, baseY - 38, 3.5, 0, Math.PI * 2);
    ctx.arc(x + 13, baseY - 38, 3.5, 0, Math.PI * 2);
    ctx.fill();

    // 口罩（基礎防護）
    if (flags.basicPPE || flags.traumaPPE) {
      this._roundRect(ctx, x - 10, baseY - 38, 20, 11, 4, '#E0F2FE', '#0284C7', 1.5);
    }

    // 頭盔（外傷防護）
    if (flags.traumaPPE) {
      ctx.fillStyle = '#FACC15';
      ctx.strokeStyle = '#854D0E';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, baseY - 52, 25, Math.PI, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // 等級徽章與角色標籤
    const badgeColor = emt.tier === 'EMT-P' ? '#F4B400' : emt.tier === 'EMT-2' ? '#1D6FA5' : '#2A9D8F';
    this._roundRect(ctx, x - 34, baseY - 94, 68, 20, 10, badgeColor, '#FFFFFF', 2);
    ctx.fillStyle = emt.tier === 'EMT-P' ? '#1E293B' : '#FFFFFF';
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`${emt.label} ${emt.tier}`, x, baseY - 80);
    ctx.restore();
  }

  _drawPatient(ctx, p, x, y, isSelected, compact) {
    const scale = p.isChild ? 0.78 : compact ? 0.86 : 1;
    ctx.save();
    ctx.translate(x, y);

    // 選中目標指示框
    if (isSelected) {
      ctx.strokeStyle = '#E63946';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.ellipse(0, 18, 48 * scale, 16 * scale, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.scale(scale, scale);
    const isLying = p.pose === 'supine' || p.pose === 'lying' || this.state.phase === 'ambulance';

    if (isLying) {
      // 躺姿 Q 版患者
      this._roundRect(ctx, -46, -12, 68, 26, 11, p.isChild ? '#F9A8D4' : '#64748B', '#1E293B', 2.5);
      // 頭
      ctx.fillStyle = p.vitals.spo2 > 0 && p.vitals.spo2 < 90 ? '#DBEAFE' : '#FDE2C8';
      ctx.strokeStyle = '#1E293B';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(-56, -2, 20, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // 表情（無意識為 X/閉眼，清醒為圓眼）
      ctx.strokeStyle = '#1E293B';
      ctx.lineWidth = 2;
      if (p.vitals.gcs <= 8) {
        ctx.beginPath();
        ctx.moveTo(-63, -5);
        ctx.lineTo(-57, -5);
        ctx.moveTo(-53, -5);
        ctx.lineTo(-47, -5);
        ctx.stroke();
      } else {
        ctx.fillStyle = '#1E293B';
        ctx.beginPath();
        ctx.arc(-60, -5, 2.2, 0, Math.PI * 2);
        ctx.arc(-50, -5, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
      // 頸圈
      if (p.treatments?.smr_collar) {
        this._roundRect(ctx, -41, -13, 12, 24, 4, '#38BDF8', '#0369A1', 2);
      }
      // 止血帶
      if (p.treatments?.tourniquet) {
        ctx.fillStyle = '#111827';
        ctx.fillRect(6, -13, 10, 28);
        ctx.fillStyle = '#FACC15';
        ctx.fillRect(9, -13, 4, 28);
      }
      // 嚴重出血特效
      if (p.statusFlags?.severeBleeding && !p.treatments?.tourniquet) {
        const r = 6 + Math.sin(this.tick * 0.25) * 2.5;
        ctx.fillStyle = '#DC2626';
        ctx.beginPath();
        ctx.arc(14, 4, r, 0, Math.PI * 2);
        ctx.fill();
      }
      // 氧氣面罩
      if (p.treatments?.o2_nrb || p.treatments?.bvm_vent || p.treatments?.eti_intubation || p.treatments?.sga_insert) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.65)';
        ctx.beginPath();
        ctx.arc(-54, 4, 9, 0, Math.PI * 2);
        ctx.fill();
      }
      // AED 貼片
      if (p.treatments?.aed_analyze || p.treatments?.manual_defib) {
        this._roundRect(ctx, -26, -8, 16, 12, 3, '#FACC15', '#854D0E', 1.5);
      }
    } else {
      // 坐姿 / 站姿 Q 版患者
      this._roundRect(ctx, -18, -22, 36, 42, 11, p.isChild ? '#F9A8D4' : '#60A5FA', '#1E293B', 2.5);
      ctx.fillStyle = '#FDE2C8';
      ctx.strokeStyle = '#1E293B';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(0, -42, 21, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#1E293B';
      ctx.beginPath();
      ctx.arc(-6, -42, 2.3, 0, Math.PI * 2);
      ctx.arc(6, -42, 2.3, 0, Math.PI * 2);
      ctx.fill();

      if (p.treatments?.o2_nrb || p.treatments?.o2_nc) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.65)';
        ctx.beginPath();
        ctx.arc(0, -35, 9, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 點滴架
    if (p.treatments?.iv_ns || p.treatments?.iv_d10w || p.treatments?.iv_d50w) {
      ctx.strokeStyle = '#64748B';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(42, 20);
      ctx.lineTo(42, -62);
      ctx.lineTo(28, -62);
      ctx.stroke();
      this._roundRect(ctx, 22, -60, 14, 22, 4, '#E0F2FE', '#0284C7', 1.5);
    }

    // 檢傷色牌（S-02）
    if (p.triageAssigned && TRIAGE_COLORS[p.triageAssigned]) {
      const tc = TRIAGE_COLORS[p.triageAssigned];
      this._roundRect(ctx, -38, -86, 76, 22, 11, tc.bg, '#FFFFFF', 2);
      ctx.fillStyle = tc.text;
      ctx.font = 'bold 11px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(tc.label, 0, -71);
    }

    // 姓名標籤
    ctx.restore();
    ctx.save();
    this._roundRect(ctx, x - 48, y + 26, 96, 21, 8, isSelected ? '#1E293B' : 'rgba(30,41,59,0.78)', '#FFFFFF', 1.5);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(p.name, x, y + 40);
    ctx.restore();
  }

  _drawERNurse(ctx, x, y) {
    this._roundRect(ctx, x - 18, y - 22, 36, 44, 12, '#0EA5E9', '#0369A1', 2.5);
    ctx.fillStyle = '#FDE2C8';
    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(x, y - 42, 21, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    this._roundRect(ctx, x - 34, y - 82, 68, 20, 8, '#0284C7', '#FFFFFF', 1.5);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('急診檢傷護', x, y - 68);
  }

  _drawStageBadge(ctx) {
    const phaseLabels = {
      scene_safety: '階段 1/4：G2 現場安全評估',
      scene_care: '階段 2/4：現場救護處置',
      ambulance: '階段 3/4：G6 救護車內照護',
      hospital: '階段 4/4：G7 到院傷病患交接',
    };
    const text = phaseLabels[this.state.phase] || '';
    this._roundRect(ctx, 16, 16, 232, 30, 15, 'rgba(30, 41, 59, 0.85)', '#FFFFFF', 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 13px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(text, 30, 36);

    // 回合顯示
    this._roundRect(ctx, LOGICAL_W - 134, 16, 118, 30, 15, 'rgba(230, 57, 70, 0.92)', '#FFFFFF', 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.fillText(`第 ${this.state.turn} 回合`, LOGICAL_W - 75, 36);
  }

  _drawSpeechPill(ctx, x, y, text, color) {
    ctx.font = 'bold 12px sans-serif';
    const w = Math.max(90, ctx.measureText(text).width + 24);
    const clampedX = Math.max(w / 2 + 10, Math.min(LOGICAL_W - w / 2 - 10, x));
    this._roundRect(ctx, clampedX - w / 2, y - 14, w, 26, 13, color, '#FFFFFF', 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.fillText(text, clampedX, y + 3);
  }

  _drawCone(ctx, x, y) {
    ctx.fillStyle = '#F97316';
    ctx.beginPath();
    ctx.moveTo(x, y - 28);
    ctx.lineTo(x - 14, y);
    ctx.lineTo(x + 14, y);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(x - 7, y - 15, 14, 5);
  }

  _drawTree(ctx, x, y) {
    ctx.fillStyle = '#8B5A2B';
    ctx.fillRect(x - 7, y - 35, 14, 42);
    ctx.fillStyle = '#4CAF50';
    ctx.beginPath();
    ctx.arc(x, y - 55, 32, 0, Math.PI * 2);
    ctx.fill();
  }

  _drawCloud(ctx, x, y, scale) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.beginPath();
    ctx.arc(0, 0, 18, 0, Math.PI * 2);
    ctx.arc(18, -5, 22, 0, Math.PI * 2);
    ctx.arc(38, 0, 17, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _roundRect(ctx, x, y, w, h, r, fill, stroke, lineWidth = 2) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    }
  }
}
