
// ============================================================
// Ask Kin — Top Supporters: ONE centralized logic for BOTH
// website + app. Change rules HERE only. Never duplicate
// grouping / banding / display-name logic in components.
// ============================================================
// Bands (UGX, monthly total, SUCCESS donations only):
//   CHAMPION >= 100,000 | FRIEND >= 50,000 | SUPPORTER >= 10,000
//   else KIND — still shown in Repeat / Multi-campaign lists if they qualify there.
// Lists:
//   topOfMonth   — by monthly total, top 10 (bands, NOT exact amounts)
//   repeatGivers — 2+ SUCCESS gifts this month, any amount, top 10 by gift count
//   multiCampaign— gave to 2+ different campaigns this month, top 10 by campaign count
// Privacy:
//   Only donors with consent (SHOW_NAME=1 / showName) appear by name.
//   Everyone else appears only as "Anonymous" (counted, never named).
//   Display name = First name + last initial ("Sarah N."), never phone/email.
//   Amounts are NEVER returned to the client — only band + counts.
const BANDS = [
  { key: 'CHAMPION',  min: 100000, label: 'Champion',  emoji: '🌟' },
  { key: 'FRIEND',    min: 50000,  label: 'Friend',    emoji: '💚' },
  { key: 'SUPPORTER', min: 10000,  label: 'Supporter', emoji: '🤝' },
  { key: 'KIND',      min: 0,      label: 'Kind Giver', emoji: '💛' },
];
function bandFor(total){ return BANDS.find(b => total >= b.min) || BANDS[BANDS.length-1]; }
function displayName(rawName){
  const parts = String(rawName||'').trim().split(/\s+/).filter(Boolean);
  if(!parts.length) return 'Anonymous';
  if(parts.length===1) return parts[0];
  return parts[0] + ' ' + parts[parts.length-1][0].toUpperCase() + '.';
}
function normKey(d){
  // FIX: backend stores placeholder '256700000000' when donor gives no phone.
  // That placeholder is shared by EVERYONE — it must NOT group people together.
  const rawPhone = String(d.phone||d.DONOR_PHONE||d.PHONE||'').replace(/\D/g,'').replace(/^256/,'0');
  const isPlaceholderPhone = !rawPhone || rawPhone === '0700000000' || rawPhone === '700000000' || rawPhone === '0000000000';
  const phone = isPlaceholderPhone ? '' : rawPhone;
  const email = String(d.email||d.DONOR_EMAIL||d.EMAIL||'').trim().toLowerCase();
  // Same problem for placeholder emails donor_<ts>@ask-kin.com — ignore them too.
  const isPlaceholderEmail = !email || /^donor_\d+@ask-kin\.com$/.test(email);
  if(phone) return 'phone:'+phone;
  if(!isPlaceholderEmail && email) return 'email:'+email;
  return 'name:'+String(d.name||d.DONOR_NAME||'').trim().toLowerCase();
}
// rows: raw DONATIONS rows (SUCCESS only, this month). Returns { month, topOfMonth, repeatGivers, multiCampaign, ticker }
function buildSupporters(rows, monthLabel){
  const byPerson = new Map();
  for(const r of rows||[]){
    const key = normKey(r);
    if(!byPerson.has(key)) byPerson.set(key,{ key, rawName:r.name||r.DONOR_NAME||'', consented: Number(r.showName??r.SHOW_NAME??r.show_name??0)===1 || String(r.showName??'').toLowerCase()==='true', total:0, gifts:0, campaigns:new Set() });
    const p = byPerson.get(key);
    // FIX: consent is OR across the group — if ANY donation in the group opted in, the person is consented.
    const rowConsented = Number(r.showName??r.SHOW_NAME??r.show_name??0)===1 || String(r.showName??'').toLowerCase()==='true';
    if (rowConsented) p.consented = true;
    // Prefer a consented row's name (e.g. 'Jackson Ntege') over an anonymous row's name (e.g. 'JK').
    const rowName = String(r.name||r.DONOR_NAME||'').trim();
    if (rowConsented && rowName) p.rawName = rowName;
    p.total += Number(r.amount||r.AMOUNT||0);
    p.gifts += 1;
    if(r.campaignId||r.CAMPAIGN_ID) p.campaigns.add(String(r.campaignId||r.CAMPAIGN_ID));
  }
  const people = [...byPerson.values()].map(p=>{
    const band = bandFor(p.total);
    const name = p.consented ? displayName(p.rawName) : 'Anonymous';
    // _key/_total are INTERNAL ONLY for sorting — stripped by clean() before return, never sent to client.
    return { _key: p.key, _total: p.total, name, anonymous: !p.consented, total: undefined, // NEVER leak exact amount
      band: band.key, bandLabel: band.label, bandEmoji: band.emoji,
      giftCount: p.gifts, campaignCount: p.campaigns.size,
      // badge: the single best story for the ticker / card
      badge: p.campaigns.size>=2 ? 'MULTI_CAMPAIGN' : p.gifts>=2 ? 'REPEAT' : 'TOP',
      badgeLabel: p.campaigns.size>=2 ? `Gave to ${p.campaigns.size} campaigns in last 31 days` : p.gifts>=2 ? `${p.gifts} donations in last 31 days` : 'Top Supporter',
    };
  });
  // FIX: sort by _total descending. Before, sort used a.key / _t which don't exist on these objects,
  // so sort compared 0-0 and kept insertion order — Jackson (80k) sat at #05 instead of #01.
  const sortByTotal = (a,b)=> (b._total||0)-(a._total||0);
  const topOfMonth   = [...people].sort(sortByTotal).slice(0,10);
  const repeatGivers = [...people].filter(p=>p.giftCount>=2).sort((a,b)=>b.giftCount-a.giftCount || sortByTotal(a,b)).slice(0,10);
  const multiCampaign= [...people].filter(p=>p.campaignCount>=2).sort((a,b)=>b.campaignCount-a.campaignCount || sortByTotal(a,b)).slice(0,10);
  // Ticker = interleaved, deduped by name+ badge, max 12 — movement, not a full list.
  const ticker = [];
  const seen = new Set();
  for(const p of [...topOfMonth.slice(0,4), ...repeatGivers.slice(0,4), ...multiCampaign.slice(0,4)]){
    const k = p.name+'|'+p.badgeLabel;
    if(seen.has(k)) continue; seen.add(k);
    ticker.push({ name:p.name, anonymous:p.anonymous, badgeLabel:p.badgeLabel, bandEmoji:p.bandEmoji, bandLabel:p.bandLabel });
  }
  const clean = (arr)=>arr.map(({_key,_total,key,_t,...rest})=>rest);
  return { month: monthLabel, topOfMonth: clean(topOfMonth), repeatGivers: clean(repeatGivers), multiCampaign: clean(multiCampaign), ticker };
}
module.exports = { BANDS, bandFor, displayName, buildSupporters };

