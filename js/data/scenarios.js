/**
 * 《救護小日常》30 大核心救護情境劇本總匯
 * 完整對應臺北市第六版作業程序手冊（內科 10 + 外科 10 + 特殊/多人檢傷 10）
 */

import { MEDICAL_SCENARIOS } from './scenarios_medical.js';
import { TRAUMA_SCENARIOS } from './scenarios_trauma.js';
import { SPECIAL_SCENARIOS } from './scenarios_special.js';

export const SCENARIOS = [
  ...MEDICAL_SCENARIOS,
  ...TRAUMA_SCENARIOS,
  ...SPECIAL_SCENARIOS,
];
