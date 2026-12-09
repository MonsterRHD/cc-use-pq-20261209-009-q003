import { customers, date, from, kinds, parks, sum } from '../meters/rules.js';
import { listReadings } from '../meters/readings.js';
import { latestByAccount, purchaseBalances } from './purchase.js';
import { transferView } from './transfer.js';

function supplyRow(totals, lot, hour) {
  const purchased = lot.amount[hour];
  const available = lot.remain[hour];
  totals.purchased += purchased;
  totals.available += available;
  totals.covered += purchased - available;
}

function balanceHours(lots) {
  return Array.from({ length: 24 }, (_, hour) => {
    const totals = Object.fromEntries(Object.keys(kinds).map(kind => [kind, {
      purchased: 0, covered: 0, available: 0,
    }]));
    for (const lot of lots) supplyRow(totals[lot.kind], lot, hour);
    const kindsUsed = Object.values(totals);
    return {
      hour,
      purchased: sum(kindsUsed.map(t => t.purchased)),
      available: sum(kindsUsed.map(t => t.available)),
      covered: sum(kindsUsed.map(t => t.covered)),
      byKind: totals,
    };
  });
}

function accountPosition(reading, packet) {
  if (!packet || packet.status === 'cancelled') {
    return {
      account: reading.account,
      currentReading: reading.revision,
      status: packet ? 'cancelled' : 'unissued',
      version: packet?.version ?? null,
      signedReading: null,
      occupied: 0,
    };
  }
  return {
    account: packet.account,
    currentReading: reading.revision,
    status: reading.revision === packet.reading.revision ? 'current' : 'review',
    version: packet.version,
    signedReading: packet.reading.revision,
    occupied: packet.covered,
  };
}

export function reconcile(data, park, day, now = null) {
  from(parks, park, '园区');
  date(day);
  const lots = purchaseBalances(data, park, day, now);
  const hours = balanceHours(lots);
  const signed = new Map(latestByAccount(data, day)
    .filter(packet => customers[packet.account].park === park)
    .map(packet => [packet.account, packet]));
  const positions = listReadings(data, day, park).map(reading => accountPosition(reading, signed.get(reading.account)));
  const transfers = transferView(data, park, day, now);
  const inbound = transfers.filter(row => row.direction === 'in');
  const outbound = transfers.filter(row => row.direction === 'out');
  return {
    park,
    day,
    totals: {
      purchased: sum(hours.map(row => row.purchased)),
      available: sum(hours.map(row => row.available)),
      occupied: sum(positions.map(row => row.occupied)),
      underReview: sum(positions.filter(row => row.status === 'review').map(row => row.occupied)),
      inbound: sum(inbound.map(row => row.pending)),
      inboundRedeemed: sum(inbound.map(row => row.redeemed)),
      outbound: sum(outbound.map(row => row.pending)),
      outboundRedeemed: sum(outbound.map(row => row.redeemed)),
    },
    positions,
    hours,
    transfers,
  };
}
