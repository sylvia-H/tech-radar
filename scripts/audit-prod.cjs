// 執行期相依稽核（ADR 0010）：high／critical 一律擋下，只放行下列白名單內的公告。
// 只比對公告本身（套件名＋GHSA）；因相依而被連帶標記的上層套件不另外放行，沿 via 追到公告為止。
// audit 指令失敗、輸出無法解析或結構不符時一律失敗。

const { spawnSync } = require('node:child_process');

const ALLOWLIST = [
  {
    id: 'GHSA-42h4-gpjh-8xhf',
    package: 'domutils',
    reason: 'removeSubsets() 的 CPU 耗用；cheerio 1.2.0 無可用修正，上游修好後移除',
  },
  {
    id: 'GHSA-67qx-9g9r-35qr',
    package: 'domutils',
    reason: 'getFeed() 的媒體物件倍增；cheerio 1.2.0 無可用修正，上游修好後移除',
  },
];

const BLOCKING = new Set(['high', 'critical']);

function runAudit() {
  // shell：Windows 上的 npm 是 npm.cmd；指令是固定字串，沒有外部輸入
  const res = spawnSync('npm audit --omit=dev --json', {
    shell: true,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  // exit 1＝有漏洞；其他非 0 值代表指令本身失敗
  if (res.error || (res.status !== 0 && res.status !== 1)) {
    throw new Error(`npm audit 執行失敗（status=${res.status}）：${res.error?.message ?? res.stderr}`);
  }
  const report = JSON.parse(res.stdout);
  if (report.error || !report.vulnerabilities || !report.metadata?.vulnerabilities) {
    throw new Error(`npm audit 輸出不是預期的報告：${res.stdout.slice(0, 500)}`);
  }
  return report;
}

/** 沿 via 追出某套件背後的所有 high／critical 公告。 */
function advisoriesOf(name, vulnerabilities, seen = new Set()) {
  if (seen.has(name)) return [];
  seen.add(name);
  const entry = vulnerabilities[name];
  if (!entry || !Array.isArray(entry.via)) {
    throw new Error(`npm audit 輸出缺少套件 ${name} 的 via`);
  }
  return entry.via.flatMap((via) => {
    if (typeof via === 'string') return advisoriesOf(via, vulnerabilities, seen);
    return BLOCKING.has(via.severity) ? [via] : [];
  });
}

function main() {
  const { vulnerabilities, metadata } = runAudit();
  const flagged = Object.keys(vulnerabilities).filter((n) => BLOCKING.has(vulnerabilities[n].severity));

  const expected = metadata.vulnerabilities.high + metadata.vulnerabilities.critical;
  if (flagged.length !== expected) {
    throw new Error(`high／critical 套件數不一致：清單 ${flagged.length}、統計 ${expected}`);
  }

  const allowed = new Set();
  const blocked = new Set();
  for (const name of flagged) {
    const advisories = advisoriesOf(name, vulnerabilities);
    if (advisories.length === 0) {
      blocked.add(`${name}：標為 high／critical 但追不到對應公告`);
    }
    for (const adv of advisories) {
      const id = String(adv.url).split('/').pop();
      const hit = ALLOWLIST.find((a) => a.id === id && a.package === adv.name);
      if (hit) allowed.add(hit);
      else blocked.add(`${adv.name} ${adv.severity} ${id}：${adv.title}`);
    }
  }

  for (const a of ALLOWLIST) {
    if (allowed.has(a)) console.log(`放行 ${a.package} ${a.id}（${a.reason}）`);
    else console.log(`白名單 ${a.package} ${a.id} 本次未出現，可移除`);
  }

  if (blocked.size > 0) {
    console.error(`未放行的 high／critical：\n${[...blocked].join('\n')}`);
    process.exitCode = 1;
    return;
  }
  console.log('稽核通過：沒有白名單以外的 high／critical。');
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}
