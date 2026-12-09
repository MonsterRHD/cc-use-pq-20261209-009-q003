import { acceptReading } from '../meters/readings.js';
import { registerLot } from '../matching/purchase.js';
import { currentPlan } from '../matching/allocate.js';
import { issue } from '../attest/certificates.js';

export const sampleDay = '2026-12-09';
export const samplePreviousDay = '2026-12-08';
const importedAt = '2026-12-09T02:30:00.000Z';

function curve(base, dayRise, eveningRise, shift = 0) {
  return Array.from({ length: 24 }, (_, hour) => {
    if (hour >= 8 + shift && hour < 17 + shift) return base + dayRise;
    if (hour >= 17 + shift && hour <= 21 + shift) return base + eveningRise;
    return base;
  });
}

function daylight(peak) {
  return Array.from({ length: 24 }, (_, hour) => Math.max(0, peak - Math.abs(hour - 12) * 15));
}

export function loadSample(data) {
  for (const day of [samplePreviousDay, sampleDay]) {
    const suffix = day.slice(-2);
    const prior = day === samplePreviousDay;
    for (const [account, load] of [
      ['MILL', curve(28, prior ? 54 : 64, 33)],
      ['DATA', curve(34, 11, 18, 1)],
      ['COLD', curve(16, 14, 36)],
    ]) {
      acceptReading(data, { account, day, revision: 1, document: 'M-' + account + '-' + suffix,
        load, comment: '登记服务日原始分时表' }, importedAt);
    }
    for (const lot of [
      { id: 'A-WIND-' + suffix, park: 'LIN', kind: 'wind', amount: curve(44, 3, 16), supplier: '清风电场' },
      { id: 'B-SOLAR-' + suffix, park: 'LIN', kind: 'solar', amount: daylight(prior ? 84 : 104), supplier: '岭上光伏' },
      { id: 'C-HYDRO-' + suffix, park: 'LIN', kind: 'hydro', amount: curve(12, 4, 0), supplier: '平江水电' },
      { id: 'D-HYDRO-' + suffix, park: 'JIANG', kind: 'hydro', amount: curve(20, 7, 26), supplier: '南江水电' },
    ]) {
      registerLot(data, { ...lot, day }, importedAt);
    }
    for (const account of (prior ? ['MILL', 'DATA', 'COLD'] : ['MILL'])) {
      const plan = currentPlan(data, account, day);
      issue(data, { account, day, expected: 0, fingerprint: plan.fingerprint, actor: 'ZHAO',
        note: '首版分时核证' }, importedAt);
    }
  }
  acceptReading(data, { account: 'MILL', day: sampleDay, revision: 2, document: 'M-MILL-09-ADJ',
    load: curve(27, 53, 40), comment: '复核白班和夜间交界时段后的更正' }, importedAt);
}
