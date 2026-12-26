import { zh } from './i18n/zh.js'
import { en } from './i18n/en.js'

export function renderDashboard(baseDomain: string, lang: 'zh' | 'en' = 'zh', mcpDownload = true): string {
  const T = lang === 'en' ? en : zh
  const D = T.dash
  const _t = JSON.stringify(D._t)
  return `<!doctype html>
<html lang="${T.htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${D.overview.title} — PageFire</title>
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">
<link rel="icon" type="image/png" sizes="64x64" href="/favicon-64.png">
<link rel="shortcut icon" href="/favicon.ico">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
<meta name="theme-color" content="#0a0a0b">
<style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
:root{
  --bg:#0a0a0b;--bg2:#0f0f11;--sur:rgba(255,255,255,.025);--sur2:rgba(255,255,255,.04);
  --bdr:rgba(255,255,255,.08);--bdr2:rgba(255,255,255,.13);
  --txt:#fafafa;--muted:#a1a1aa;--dim:#71717a;
  --fire:#f97316;--fire2:#fb923c;--fire-dim:rgba(249,115,22,.12);
  --red:#f87171;--green:#4ade80
}
html{-webkit-font-smoothing:antialiased}
body{background:var(--bg);color:var(--txt);font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;min-height:100vh;line-height:1.6;font-size:14px}
a{color:inherit;text-decoration:none}
code{font-family:'SF Mono',ui-monospace,'Fira Code',Consolas,monospace}

nav{border-bottom:1px solid var(--bdr);background:rgba(10,10,11,.8);backdrop-filter:blur(20px);position:sticky;top:0;z-index:50}
.nav-i{max-width:1080px;margin:0 auto;padding:0 24px;height:58px;display:flex;align-items:center;justify-content:space-between}
.logo{display:flex;align-items:center;gap:9px;font-weight:650;font-size:15.5px;letter-spacing:-.2px}
.flame{width:26px;height:26px;border-radius:7px;background:var(--fire-dim);border:1px solid rgba(249,115,22,.25);display:grid;place-items:center;font-size:13px}
.nav-r{display:flex;align-items:center;gap:14px}
.uname{font-size:13px;color:var(--muted)}
.btn-ghost{font-size:13px;color:var(--muted);padding:6px 12px;border-radius:8px;border:1px solid var(--bdr);cursor:pointer;background:none;transition:.15s}
.btn-ghost:hover{color:var(--txt);border-color:var(--bdr2);background:var(--sur)}
.btn-ghost.lang{font-size:12.5px;padding:5px 10px}

/* sidebar layout */
.layout{max-width:1080px;margin:0 auto;padding:36px 24px 80px;display:flex;gap:34px}
.side{width:180px;flex-shrink:0;display:flex;flex-direction:column;gap:3px;position:sticky;top:92px;align-self:flex-start}
.snav{text-align:left;background:none;border:none;color:var(--muted);font-size:13.5px;font-family:inherit;padding:9px 13px;border-radius:9px;cursor:pointer;transition:.15s;display:flex;align-items:center;gap:9px}
.snav:hover{color:var(--txt);background:var(--sur)}
.snav.active{color:var(--fire2);background:var(--fire-dim);font-weight:600}
.snav .si{font-size:14px;width:18px;text-align:center}
.snav-link{margin-top:10px;padding:9px 13px;font-size:13px;color:var(--dim);display:flex;align-items:center;gap:9px}
.snav-link:hover{color:var(--fire2)}
.content{flex:1;min-width:0}
.pane{display:none}
.pane.active{display:block}

.head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:8px;flex-wrap:wrap}
h1{font-size:23px;font-weight:680;letter-spacing:-.5px}
.sub{color:var(--dim);font-size:13.5px;margin-bottom:26px}
.btn-primary{background:#fafafa;color:#0a0a0b;font-weight:600;font-size:13.5px;padding:9px 16px;border-radius:9px;border:none;cursor:pointer;transition:.15s;white-space:nowrap}
.btn-primary:hover{background:#e4e4e7;transform:translateY(-1px)}
.btn-primary:disabled{opacity:.5;cursor:default;transform:none}

/* overview */
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin-bottom:26px}
.stat{border:1px solid var(--bdr);border-radius:14px;background:var(--bg2);padding:20px 22px}
.stat-v{font-size:27px;font-weight:680;letter-spacing:-1px;font-variant-numeric:tabular-nums}
.stat-l{font-size:12.5px;color:var(--dim);margin-top:3px}
.card{border:1px solid var(--bdr);border-radius:14px;background:var(--bg2);padding:20px 22px;font-size:13px;color:var(--muted);line-height:1.8}
.card h3{font-size:14px;color:var(--txt);font-weight:620;margin-bottom:8px}
.card code{background:#0a0a0b;border:1px solid var(--bdr);border-radius:6px;padding:2px 7px;color:var(--fire2);font-size:12px}

/* key list */
.keys{border:1px solid var(--bdr);border-radius:14px;overflow:hidden;background:var(--bg2)}
.krow{display:flex;align-items:center;gap:16px;padding:18px 22px;border-bottom:1px solid var(--bdr);transition:.15s}
.krow:last-child{border-bottom:none}
.krow:hover{background:var(--sur)}
.kmain{flex:1;min-width:0}
.klabel{font-weight:600;font-size:14px;display:flex;align-items:center;gap:9px;margin-bottom:3px}
.dot{width:6px;height:6px;border-radius:50%;flex-shrink:0}
.dot.on{background:var(--green);box-shadow:0 0 8px rgba(74,222,128,.6)}
.dot.off{background:var(--dim)}
.kurl{font-size:12.5px;color:var(--muted);font-family:'SF Mono',ui-monospace,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block}
.kurl:hover{color:var(--fire2)}
.kmeta{display:flex;gap:18px;align-items:center;flex-shrink:0}
.kmcol{text-align:right}
.kmv{font-size:13px;font-weight:600;font-variant-numeric:tabular-nums}
.kml{font-size:11px;color:var(--dim);margin-top:1px}
.ktoken{font-size:12px;color:var(--dim);font-family:'SF Mono',ui-monospace,monospace}
.kact{display:flex;gap:6px}
.icon-btn{width:30px;height:30px;border-radius:8px;border:1px solid var(--bdr);background:none;color:var(--muted);cursor:pointer;display:grid;place-items:center;font-size:13px;transition:.15s}
.icon-btn:hover{border-color:var(--bdr2);color:var(--txt);background:var(--sur)}
.icon-btn.danger:hover{border-color:rgba(248,113,113,.4);color:var(--red);background:rgba(248,113,113,.08)}
.badge-rev{font-size:11px;color:var(--dim);border:1px solid var(--bdr);padding:2px 8px;border-radius:6px}

/* empty */
.empty{text-align:center;padding:60px 24px;color:var(--dim)}
.empty .e-ico{font-size:30px;margin-bottom:14px;opacity:.5}
.empty p{font-size:14px;margin-bottom:22px}

/* deployments grouped by key */
.group{border:1px solid var(--bdr);border-radius:14px;overflow:hidden;background:var(--bg2);margin-bottom:16px}
.ghead{display:flex;align-items:center;gap:10px;padding:12px 20px;background:var(--sur);border-bottom:1px solid var(--bdr);font-size:13px}
.gname{font-weight:600}
.gspace{font-family:'SF Mono',ui-monospace,monospace;color:var(--dim);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gcount{margin-left:auto;color:var(--dim);font-size:12px;white-space:nowrap}
.drow{display:flex;align-items:center;gap:14px;padding:14px 20px;border-bottom:1px solid var(--bdr);transition:.15s}
.drow:last-child{border-bottom:none}
.drow:hover{background:var(--sur)}
.dmain{flex:1;min-width:0}
.dtitle{font-weight:550;font-size:13.5px;margin-bottom:2px;display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.durl{font-size:12px;color:var(--muted);font-family:'SF Mono',ui-monospace,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block;max-width:100%}
.durl:hover{color:var(--fire2)}
.dmeta{display:flex;gap:16px;align-items:center;flex-shrink:0;text-align:right}
.dmv{font-size:12.5px;font-variant-numeric:tabular-nums;color:var(--muted)}
.dml{font-size:10.5px;color:var(--dim);margin-top:1px}
.bdg{font-size:10.5px;padding:1px 7px;border-radius:5px;border:1px solid var(--bdr);color:var(--dim);font-weight:500;white-space:nowrap}
.bdg.lock{color:var(--fire2);border-color:rgba(249,115,22,.3);background:var(--fire-dim)}
.bdg.pin{color:var(--green);border-color:rgba(74,222,128,.3)}
.bdg.ok{color:var(--green);border-color:rgba(74,222,128,.3);background:rgba(74,222,128,.06)}
.bdg.warn{color:#eab308;border-color:rgba(234,179,8,.35);background:rgba(234,179,8,.06)}
.bdg.err{color:var(--red);border-color:rgba(248,113,113,.35);background:rgba(248,113,113,.06)}
.dact{display:flex;gap:6px;flex-shrink:0}

/* custom domains */
.site-pick{position:relative}
.site-list{position:absolute;left:0;right:0;top:calc(100% + 4px);background:#0f0f11;border:1px solid var(--bdr2);border-radius:9px;max-height:210px;overflow:auto;z-index:5;box-shadow:0 10px 30px rgba(0,0,0,.5)}
.site-item{padding:9px 12px;font-size:13px;cursor:pointer;display:flex;justify-content:space-between;gap:10px;align-items:center;color:var(--txt);min-width:0}
.site-item>span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.site-item.on,.site-item:hover{background:rgba(249,115,22,.1)}
.site-item .sid{color:var(--dim);font-family:'SF Mono',ui-monospace,monospace;font-size:11.5px;flex-shrink:0}
.site-empty{padding:9px 12px;font-size:12.5px;color:var(--dim)}
.steps{margin:12px 0;padding:12px 14px;background:var(--fire-dim);border:1px solid rgba(249,115,22,.25);border-radius:10px}
.step{font-size:12.5px;color:var(--muted);line-height:1.75}
.step+.step{margin-top:6px}
.step b{color:var(--fire2);margin-right:6px;font-weight:650}
.dset{margin-top:8px;border:1px solid var(--bdr);border-radius:9px;padding:9px 11px;display:flex;flex-direction:column;gap:6px;background:rgba(255,255,255,.02);max-width:640px}
.dset-row{display:flex;align-items:center;gap:8px;font-size:12px;flex-wrap:wrap}
.dset-row .rt{color:var(--fire2);font-weight:600;width:46px;flex-shrink:0;font-family:'SF Mono',ui-monospace,monospace;font-size:11px}
.dset-row code{color:var(--muted);font-family:'SF Mono',ui-monospace,monospace;font-size:11.5px;word-break:break-all}
.dset-row .arr{color:var(--dim)}
.dset-row .icon-btn{margin-left:auto;flex-shrink:0}
.dset-row .rl{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.dset-row .rlh{font-size:10.5px;color:var(--dim);display:flex;align-items:center;gap:6px}
.dset-row .rlh .icon-btn{margin-left:auto;font-size:10px;padding:2px 5px}
.dset-note{font-size:10.5px;color:var(--dim);word-break:break-all;line-height:1.5}
.phint{font-size:11.5px;color:var(--dim);margin-top:4px;line-height:1.6}
.steps-live{margin-top:8px;display:flex;flex-direction:column;gap:4px}
.stline{display:flex;align-items:baseline;gap:8px;font-size:12px;line-height:1.6}
.stline>span:last-child{color:var(--muted)}
.st-ok{color:var(--green);font-weight:650;flex-shrink:0}
.st-err{color:var(--red);font-weight:650;flex-shrink:0}
.st-wait{color:var(--dim);flex-shrink:0}
.stline.lastcheck{color:var(--dim);font-size:11px;margin-top:2px}
.st-msg{color:var(--red);font-size:11.5px}
.strow{display:flex;align-items:center;gap:7px}
.spin{display:inline-block;width:12px;height:12px;border:2px solid var(--bdr2);border-top-color:var(--fire2);border-radius:50%;animation:rot .8s linear infinite;flex-shrink:0}
@keyframes rot{to{transform:rotate(360deg)}}
.btn-mini{margin-top:8px;background:var(--fire-dim);border:1px solid rgba(249,115,22,.3);color:var(--fire2);border-radius:8px;padding:6px 14px;font-size:12.5px;cursor:pointer;transition:.15s;font-family:inherit}
.btn-mini:hover{background:rgba(249,115,22,.2)}
.btn-mini:disabled{opacity:.6;cursor:default}
.dlink{color:inherit;text-decoration:none}
.dlink:hover{color:var(--fire2);text-decoration:underline}
.dlink .lk{font-size:10px;opacity:.55;margin-left:2px}
.records{border:1px solid var(--bdr);border-radius:10px;overflow:hidden;margin:14px 0}
.rrow{display:flex;align-items:center;gap:12px;padding:10px 14px;border-bottom:1px solid var(--bdr);font-size:12.5px}
.rrow.col{align-items:flex-start}
.rbody{flex:1;min-width:0;display:flex;flex-direction:column;gap:7px}
.rline{display:flex;align-items:center;gap:8px;min-width:0}
.rline code{color:var(--txt);font-family:'SF Mono',ui-monospace,monospace;font-size:12px;word-break:break-all;flex:1;min-width:0}
.rline.full code{color:var(--dim);font-size:11px}
.rk{color:var(--muted);font-size:11.5px;flex-shrink:0;max-width:240px;line-height:1.5}
.copy.sm{padding:3px 8px;font-size:11px}
/* DNS record rows are flex lines — keep each copy button inline beside its
   field (the .copy absolute rule above is for the key/token dialog). */
.rline .copy{position:static;margin-left:8px}
.rrow:last-child{border-bottom:none}
.rtype{font-weight:600;color:var(--fire2);width:52px;flex-shrink:0;font-family:'SF Mono',ui-monospace,monospace}
.rname{width:190px;flex-shrink:0;color:var(--muted);font-family:'SF Mono',ui-monospace,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rval{flex:1;min-width:0;color:var(--txt);font-family:'SF Mono',ui-monospace,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:ltr}
select{width:100%;background:#0a0a0b;border:1px solid var(--bdr);border-radius:9px;padding:10px 13px;color:var(--txt);font-size:14px;outline:none;transition:.15s;font-family:inherit}
select:focus{border-color:rgba(249,115,22,.5);box-shadow:0 0 0 3px var(--fire-dim)}
.dnote{font-size:12px;color:var(--muted);background:var(--sur);border:1px solid var(--bdr);border-radius:8px;padding:9px 12px;margin-bottom:14px;line-height:1.7}

/* modal */
.ov{display:none;position:fixed;inset:0;z-index:100;background:rgba(0,0,0,.6);backdrop-filter:blur(5px);overflow-y:auto;padding:16px}
.ov.show{display:flex}
.modal{background:#121214;border:1px solid var(--bdr2);border-radius:16px;padding:28px;width:100%;max-width:430px;max-height:calc(100vh - 32px);overflow-y:auto;position:relative;margin:auto}
.modal h2{font-size:17px;font-weight:660;margin-bottom:4px;letter-spacing:-.2px}
.modal .mdesc{font-size:13px;color:var(--dim);margin-bottom:22px}
.x{position:absolute;top:16px;right:18px;background:none;border:none;color:var(--dim);font-size:22px;cursor:pointer;line-height:1}
.x:hover{color:var(--txt)}
.wiz{display:flex;align-items:center;gap:10px;margin-bottom:16px;flex-wrap:wrap}
.wstep{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dim);font-weight:500}
.wstep .wn{width:18px;height:18px;border-radius:50%;border:1px solid var(--bdr2);display:grid;place-items:center;font-size:10.5px;flex-shrink:0}
.wstep.active{color:var(--fire2);font-weight:600}
.wstep.active .wn{border-color:var(--fire2);color:var(--fire2)}
.wstep.done{color:var(--green)}
.wstep.done .wn{border-color:rgba(74,222,128,.4);color:var(--green)}
.wsep{color:var(--bdr2);font-size:11px}
label{font-size:12.5px;color:var(--muted);display:block;margin-bottom:6px;font-weight:500}
.field{margin-bottom:16px}
input{width:100%;background:#0a0a0b;border:1px solid var(--bdr);border-radius:9px;padding:10px 13px;color:var(--txt);font-size:14px;outline:none;transition:.15s;font-family:inherit}
input:focus{border-color:rgba(249,115,22,.5);box-shadow:0 0 0 3px var(--fire-dim)}
.hint{font-size:11.5px;color:var(--dim);margin-top:5px}
.err{display:none;background:rgba(248,113,113,.08);border:1px solid rgba(248,113,113,.25);border-radius:8px;padding:9px 12px;font-size:13px;color:#fca5a5;margin-bottom:14px}
.modal .btn-primary{width:100%;padding:11px}
.reveal{text-align:center}
.reveal .r-ico{width:46px;height:46px;border-radius:12px;background:var(--fire-dim);border:1px solid rgba(249,115,22,.25);display:grid;place-items:center;font-size:22px;margin:0 auto 16px}
.reveal h2{margin-bottom:4px}
.tokbox{position:relative;margin:18px 0 8px}
.tokbox code{display:block;background:#0a0a0b;border:1px solid var(--bdr);border-radius:10px;padding:13px 46px 13px 14px;font-size:12px;color:var(--fire2);word-break:break-all;text-align:left;line-height:1.6}
.copy{position:absolute;right:9px;top:9px;background:var(--sur2);border:1px solid var(--bdr);border-radius:7px;padding:5px 9px;color:var(--muted);cursor:pointer;font-size:12px;transition:.15s}
.copy:hover{color:var(--txt);border-color:var(--bdr2)}
.warn-once{font-size:12px;color:var(--fire2);background:var(--fire-dim);border-radius:8px;padding:8px 12px;margin-bottom:18px}
.toast{position:fixed;bottom:28px;left:50%;transform:translateX(-50%) translateY(20px);background:#fafafa;color:#0a0a0b;font-size:13px;font-weight:600;padding:10px 18px;border-radius:10px;opacity:0;transition:.25s;z-index:200;pointer-events:none;max-width:min(92vw,640px)}
.toast.warn{background:#450a0a;color:#fca5a5;border:1px solid rgba(248,113,113,.4)}
.toast.show{opacity:1;transform:translateX(-50%) translateY(0)}
/* progress bar */
.bar{display:flex;align-items:center;gap:10px;margin-top:6px}
.bar-track{flex:1;height:6px;background:var(--sur2);border-radius:4px;overflow:hidden;min-width:60px}
.bar-fill{height:100%;border-radius:4px;background:var(--fire);transition:width .3s}
.bar-fill.yellow{background:#eab308}
.bar-fill.red{background:var(--red)}
.bar-label{font-size:11px;color:var(--dim);white-space:nowrap}
@media(max-width:720px){.layout{flex-direction:column;gap:18px;padding:24px 16px 60px}.side{width:auto;flex-direction:row;position:static;overflow-x:auto;gap:4px}.snav-link{display:none}.stats{grid-template-columns:1fr 1fr}}
@media(max-width:560px){.kmeta,.dmeta{display:none}}
</style>
</head>
<body>
<nav><div class="nav-i">
  <a class="logo" href="${lang === 'en' ? '/en' : '/'}"><img src="/logo.png" alt="PageFire" style="height:34px;width:auto;display:block"></a>
  <div class="nav-r">
    <a class="btn-ghost" href="${lang === 'en' ? '/en/playground' : '/playground'}" style="text-decoration:none">${D.nav.playground}</a>
    <span class="uname" id="uname"></span>
    <a class="btn-ghost lang" href="${D.nav.switchLangHref}" style="text-decoration:none">${D.nav.switchLang}</a>
    <button class="btn-ghost" onclick="logout()">${D.nav.btnLogout}</button>
  </div>
</div></nav>

<div class="layout">
  <aside class="side">
    <button class="snav active" data-pane="overview" onclick="switchPane('overview')"><span class="si">▦</span>${D.side.overview}</button>
    <button class="snav" data-pane="keys" onclick="switchPane('keys')"><span class="si">🔑</span>${D.side.keys}</button>
    <button class="snav" data-pane="deploy" onclick="switchPane('deploy')"><span class="si">📦</span>${D.side.deploy}</button>
    <button class="snav" data-pane="domains" onclick="switchPane('domains')"><span class="si">🌐</span>${D.side.domains}</button>
    <button class="snav" data-pane="account" onclick="switchPane('account')"><span class="si">⚙</span>${D.side.account}</button>
    <a class="snav-link" href="${lang === 'en' ? '/en/playground' : '/playground'}"><span class="si">⚡</span>${D.side.playgroundLink}</a>
  </aside>

  <main class="content">
    <!-- overview -->
    <section class="pane active" id="pane-overview">
      <div class="head"><div>
        <h1>${D.overview.title}</h1>
        <div class="sub" id="ov-sub">&nbsp;</div>
      </div></div>
      <div class="stats">
        <div class="stat"><div class="stat-v" id="ov-keys">${D._t.statEmpty}</div><div class="stat-l">${D.overview.statKeys}</div></div>
        <div class="stat"><div class="stat-v" id="ov-deps">${D._t.statEmpty}</div><div class="stat-l">${D.overview.statSites}</div></div>
        <div class="stat" id="ov-size-stat">
          <div class="stat-v" id="ov-size">${D._t.statEmpty}</div>
          <div class="stat-l">${D.overview.statSize}</div>
          <div class="bar" id="ov-size-bar" style="display:none">
            <div class="bar-track"><div class="bar-fill" id="ov-size-fill" style="width:0%"></div></div>
            <span class="bar-label" id="ov-size-label"></span>
          </div>
        </div>
      </div>
      <div class="card">
        <h3>${D.overview.howTitle}</h3>
        ${D.overview.howText}
      </div>
    </section>

    <!-- API Keys -->
    <section class="pane" id="pane-keys">
      <div class="head">
        <div>
          <h1>${D.keys.title}</h1>
          <div class="sub">${D.keys.sub}</div>
        </div>
        <button class="btn-primary" onclick="openCreate()">${D.keys.btnCreate}</button>
      </div>
      <div id="list"></div>
    </section>

    <!-- deployments -->
    <section class="pane" id="pane-deploy">
      <div class="head"><div>
        <h1>${D.deploy.title}</h1>
        <div class="sub">${D.deploy.sub}</div>
      </div></div>
      <div id="deploy-list"></div>
    </section>

    <!-- custom domains -->
    <section class="pane" id="pane-domains">
      <div class="head">
        <div>
          <h1>${D.domains.title}</h1>
          <div class="sub">${D.domains.sub}</div>
        </div>
        <button class="btn-primary" id="domain-add-btn" onclick="openDomainAdd()">${D.domains.btnAdd}</button>
      </div>
      <div id="domain-list"></div>
    </section>

    <!-- account -->
    <section class="pane" id="pane-account">
      <div class="head"><div>
        <h1>${D.account.title}</h1>
        <div class="sub">${D.account.sub}</div>
      </div></div>
      <div class="card" style="margin-bottom:16px">
        <h3>${D.account.basicTitle}</h3>
        <div style="display:flex;gap:48px;flex-wrap:wrap;margin-top:8px">
          <div><div style="font-size:11.5px;color:var(--dim)">${D.account.labelUsername}</div><div id="ac-user" style="font-size:14.5px;color:var(--txt);margin-top:3px">${D._t.statEmpty}</div></div>
          <div><div style="font-size:11.5px;color:var(--dim)">${D.account.labelCreatedAt}</div><div id="ac-since" style="font-size:14.5px;color:var(--txt);margin-top:3px">${D._t.statEmpty}</div></div>
        </div>
      </div>
      <div class="card">
        <h3>${D.account.pwTitle}</h3>
        <div class="err" id="pw-err" style="margin-top:12px"></div>
        <div class="field" style="max-width:340px"><label>${D.account.labelCurrentPw}</label><input id="pw-cur" type="password" placeholder="${D.account.phCurrentPw}"></div>
        <div class="field" style="max-width:340px"><label>${D.account.labelNewPw}</label><input id="pw-new" type="password" placeholder="${D.account.phNewPw}"></div>
        <div class="field" style="max-width:340px"><label>${D.account.labelConfirmPw}</label><input id="pw-cf" type="password" placeholder="${D.account.phConfirmPw}"></div>
        <button class="btn-primary" id="pw-btn" onclick="changePassword()">${D.account.btnUpdatePw}</button>
      </div>
    </section>
  </main>
</div>

<!-- create modal -->
<div class="ov" id="ov-create">
  <div class="modal">
    <button class="x" onclick="closeModal('ov-create')">×</button>
    <h2>${D.modal.createTitle}</h2>
    <div class="mdesc">${D.modal.createDesc}</div>
    <div class="err" id="c-err"></div>
    <div class="field">
      <label>${D.modal.labelName} <span style="color:var(--dim)">${D.modal.nameOpt}</span></label>
      <input id="c-label" placeholder="${D.modal.phName}" maxlength="40">
    </div>
    <div class="field">
      <label>${D.modal.labelSpaceId} <span style="color:var(--dim)">${D.modal.spaceIdOpt}</span></label>
      <input id="c-space" placeholder="${D.modal.phSpaceId}" maxlength="20">
      <div class="hint">${D.modal.spaceHint}<code id="c-preview">&lt;space_id&gt;.${baseDomain}</code></div>
    </div>
    <button class="btn-primary" id="c-btn" onclick="createKey()">${D.modal.btnCreate}</button>
  </div>
</div>

<!-- reveal modal -->
<div class="ov" id="ov-reveal">
  <div class="modal reveal">
    <div class="r-ico">🔑</div>
    <h2>${D.modal.revealTitle}</h2>
    <div class="mdesc" id="r-space"></div>
    <div class="warn-once">${D.modal.revealWarn}</div>
    <div class="tokbox">
      <code id="r-token"></code>
      <button class="copy" onclick="copyTok()">${D.modal.btnCopy}</button>
    </div>
    ${mcpDownload ? '<button class="btn-primary" style="margin-top:14px" id="r-download" onclick="downloadFromReveal()">' + D.modal.btnDownloadConfig + '</button>' : ''}
    <button class="btn-primary" style="margin-top:8px;background:none;border:1px solid var(--bdr);color:var(--muted)" onclick="closeReveal()">${D.modal.btnDone}</button>
  </div>
</div>

<!-- edit space_id modal -->
<div class="ov" id="ov-space">
  <div class="modal">
    <button class="x" onclick="closeModal('ov-space')">×</button>
    <h2>${D.modal.spaceTitle}</h2>
    <div class="mdesc">${D.modal.spaceDesc}</div>
    <div class="err" id="s-err"></div>
    <div class="field">
      <label>${D.modal.labelNewSpaceId}</label>
      <input id="s-input" placeholder="${D.modal.phSpaceId}" maxlength="20">
      <div class="hint">${D.modal.spacePreviewHint}<code id="s-preview">&lt;space_id&gt;.${baseDomain}</code></div>
    </div>
    <div class="warn-once">${D.modal.spaceWarn}</div>
    <button class="btn-primary" id="s-btn" onclick="saveSpaceId()">${D.modal.btnSave}</button>
  </div>
</div>

<div class="toast" id="toast"></div>

<!-- bind custom domain modal -->
<div class="ov" id="ov-domain">
  <div class="modal" style="max-width:min(92vw, 760px)">
    <button class="x" onclick="closeModal('ov-domain')">×</button>
    <div class="wiz">
      <div class="wstep" id="wiz-1"><span class="wn">1</span>${D.modal.wizSite}</div>
      <div class="wsep">→</div>
      <div class="wstep" id="wiz-2"><span class="wn">2</span>${D.modal.wizDns}</div>
      <div class="wsep">→</div>
      <div class="wstep" id="wiz-3"><span class="wn">3</span>${D.modal.wizLive}</div>
    </div>
    <div id="domain-step-form">
      <h2>${D.modal.domainAddTitle}</h2>
      <div class="mdesc">${D.modal.domainAddDesc}</div>
      <div class="err" id="d-err"></div>      <div class="field">
        <label>${D.modal.labelDomainSite}</label>
        <div class="site-pick">
          <input id="d-site" placeholder="${D.modal.phSiteSearch}" autocomplete="off" autocapitalize="off" spellcheck="false" oninput="renderSiteList(this.value)" onfocus="renderSiteList(this.value)" onkeydown="siteKey(event)" onblur="closeSiteListSoon()">
          <div id="d-site-list" class="site-list" style="display:none"></div>
        </div>
      </div>
      <div class="field">
        <label>${D.modal.labelDomainHost}</label>
        <input id="d-host" placeholder="${D.modal.phDomainHost}" maxlength="253" autocapitalize="off" spellcheck="false">
        <div class="hint">${D.modal.domainHint}</div>
      </div>
      <button class="btn-primary" id="d-btn" onclick="addDomain()">${D.modal.btnDomainNext}</button>
    </div>
    <div id="domain-step-records" style="display:none">
      <h2>${D.modal.domainRecordsTitle}</h2>
      <div class="mdesc" id="d-records-sub"></div>
      <div class="steps-live" id="d-steps-live"></div>
      <div class="records">
        <div class="rrow col">
          <span class="rtype">CNAME</span>
          <div class="rbody">
            <div class="rline"><span class="rk">${D.modal.labelHostRecord}</span><code id="d-cname-host"></code><button class="copy sm" onclick="copyDomainRecord('d-cname-host')">${D.modal.btnCopy}</button></div>
            <div class="rline"><span class="rk">${D.modal.labelRecordValue}</span><code id="d-cname-value"></code><button class="copy sm" id="d-copy-cname" onclick="copyDomainRecord('d-cname-value')">${D.modal.btnCopy}</button></div>
            <div class="rline full"><span class="rk">${D.modal.labelFullRecord}</span><code id="d-cname-full"></code></div>
          </div>
        </div>
        <div class="rrow col">
          <span class="rtype">TXT</span>
          <div class="rbody">
            <div class="rline"><span class="rk">${D.modal.labelHostRecord}</span><code id="d-txt-host"></code><button class="copy sm" onclick="copyDomainRecord('d-txt-host')">${D.modal.btnCopy}</button></div>
            <div class="rline"><span class="rk">${D.modal.labelRecordValue}</span><code id="d-txt-value"></code><button class="copy sm" id="d-copy-txt" onclick="copyDomainRecord('d-txt-value')">${D.modal.btnCopy}</button></div>
            <div class="rline full"><span class="rk">${D.modal.labelFullRecord}</span><code id="d-txt-full"></code></div>
          </div>
        </div>
      </div>
      <button class="btn-mini" id="d-check-btn" data-id="" onclick="checkDomain(this)" style="margin:4px 0 10px">${D.modal.btnCheckNow}</button>
      <div class="warn-once">${D.modal.domainVerifyOnce}</div>
      <button class="btn-primary" onclick="finishDomainAdd()">${D.modal.btnDone}</button>
    </div>
  </div>
</div>

<script>
const $ = id => document.getElementById(id)
const baseDomain = ${JSON.stringify(baseDomain)}
const _t = ${_t}
const DOM = ${JSON.stringify(D.domains)}
const MCP_DL = ${JSON.stringify(mcpDownload)}
const state = { keys: [], groups: [], me: null, domains: [], domainMeta: { enabled: false, cname_target: '', quota: null }, lastCreatedKeyId: null }

async function api(path, opts) {
  const r = await fetch(path, { credentials: 'same-origin', ...opts })
  if (r.status === 401) { location.href = '${lang === 'en' ? '/en' : '/'}'; throw new Error('unauth') }
  return r
}
function toast(msg, isWarn) { const t = $('toast'); t.textContent = msg; t.classList.toggle('warn', !!isWarn); t.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show', 'warn'), isWarn ? 4200 : 1600) }
function fmtDate(ts) { const d = new Date(ts); return d.getFullYear() + '/' + String(d.getMonth()+1).padStart(2,'0') + '/' + String(d.getDate()).padStart(2,'0') }
function fmtSize(b){ if(b<1024) return b+' B'; if(b<1048576) return (b/1024).toFixed(1)+' KB'; return (b/1048576).toFixed(1)+' MB' }
function fmtDateTime(ts){ const d=new Date(ts); const p=n=>String(n).padStart(2,'0'); return d.getFullYear()+'/'+p(d.getMonth()+1)+'/'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes()) }
function esc(s){ return String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])) }

function switchPane(name) {
  document.querySelectorAll('.snav').forEach(b => b.classList.toggle('active', b.dataset.pane === name))
  document.querySelectorAll('.pane').forEach(p => p.classList.toggle('active', p.id === 'pane-' + name))
}

async function init() {
  try {
    const me = await (await api('/api/me')).json()
    state.me = me
    $('uname').textContent = me.username
    $('ov-sub').textContent = _t.statEmpty.replace ? _t.statEmpty : ''
    $('ov-sub').textContent = ${JSON.stringify(D.overview.subGreet)}.replace('{user}', me.username)
    $('ac-user').textContent = me.username
    $('ac-since').textContent = me.created_at ? fmtDate(me.created_at) : _t.statEmpty
  } catch { return }
  loadKeys()
  loadDeployments()
  loadDomains()
}

function renderOverview() {
  const activeKeys = state.keys.filter(k => k.status === 'active').length
  let deps = 0, size = 0
  for (const g of state.groups) for (const d of g.deployments) { deps++; size += d.size_bytes }
  $('ov-keys').textContent = activeKeys
  $('ov-deps').textContent = deps
  $('ov-size').textContent = fmtSize(size)
  // Usage bar (from /api/me aggregated stats)
  const u = state.me?.usage
  if (u && u.quota_bytes > 0) {
    const pct = Math.min(100, u.size_bytes / u.quota_bytes * 100)
    const fill = $('ov-size-fill')
    fill.style.width = pct + '%'
    fill.className = 'bar-fill' + (pct >= 95 ? ' red' : pct >= 80 ? ' yellow' : '')
    $('ov-size-label').textContent = fmtSize(u.size_bytes) + ' / ' + fmtSize(u.quota_bytes)
    $('ov-size-bar').style.display = ''
  } else {
    $('ov-size-bar').style.display = 'none'
  }
}

async function loadKeys() {
  const { keys } = await (await api('/api/keys')).json()
  state.keys = keys
  renderOverview()
  const list = $('list')
  if (!keys.length) {
    list.innerHTML = '<div class="keys"><div class="empty"><div class="e-ico">🔑</div><p>${D.keys.emptyTitle}</p><button class="btn-primary" onclick="openCreate()">${D.keys.emptyBtn}</button></div></div>'
    return
  }
  const rows = keys.map(k => {
    const on = k.status === 'active'
    const actions = !on ? '<span class="badge-rev">${D.keys.revokedBadge}</span>'
      : (MCP_DL ? '<button class="icon-btn" title="${D.keys.titleDownload}" data-id="' + k.id + '" onclick="downloadMcpConfig(this)">⤓</button>' : '') +
        '<button class="icon-btn" title="${D.keys.titleTest}" onclick="testKey(\\'' + k.id + '\\',this)">⚡</button>' +
        '<button class="icon-btn" title="${D.keys.titleEdit}" data-id="' + k.id + '" data-sid="' + esc(k.space_id) + '" onclick="openSpaceEdit(this)">✎</button>' +
        '<button class="icon-btn danger" title="${D.keys.titleRevoke}" data-id="' + k.id + '" data-label="' + esc(k.label || k.space_id) + '" onclick="revoke(this)">✕</button>'
    const pct = on && k.quota_bytes > 0 ? Math.min(100, k.size_bytes / k.quota_bytes * 100) : -1
    const barClass = pct >= 95 ? ' red' : pct >= 80 ? ' yellow' : ''
    const usageBar = on && pct >= 0
      ? '<div class="bar" style="margin-top:4px"><div class="bar-track" style="height:4px"><div class="bar-fill' + barClass + '" style="width:' + pct + '%"></div></div><span class="bar-label" style="font-size:10px">' + fmtSize(k.size_bytes) + ' / ' + fmtSize(k.quota_bytes) + '</span></div>'
      : ''
    return '<div class="krow">' +
      '<div class="kmain">' +
        '<div class="klabel"><span class="dot ' + (on?'on':'off') + '"></span>' + esc(k.label || k.space_id) + '</div>' +
        (on ? '<a class="kurl" href="' + k.base_url + '" target="_blank" rel="noopener">' + k.base_url.replace('https://','') + '</a>'
            : '<span class="kurl">' + k.token_masked + '</span>') +
        usageBar +
      '</div>' +
      '<div class="kmeta">' +
        '<div class="kmcol"><div class="kmv">' + k.deployment_count + '</div><div class="kml">${D.keys.colDeploy}</div></div>' +
        '<div class="kmcol"><div class="ktoken">' + k.token_masked + '</div><div class="kml">' + fmtDate(k.created_at) + '</div></div>' +
      '</div>' +
      '<div class="kact">' + actions + '</div>' +
    '</div>'
  }).join('')
  list.innerHTML = '<div class="keys">' + rows + '</div>'
}

async function loadDeployments() {
  let data
  try { data = await (await api('/api/deployments')).json() } catch { return }
  state.groups = data.groups || []
  renderOverview()
  const el = $('deploy-list')
  if (!state.groups.length) {
    el.innerHTML = '<div class="group"><div class="empty"><div class="e-ico">📦</div><p>${D.deploy.emptyTitle}</p></div></div>'
    return
  }
  el.innerHTML = state.groups.map(g => {
    const rows = g.deployments.map(d => {
      const badges =
        (d.access === 'password' ? '<span class="bdg lock">${D.deploy.badgeLock}</span>' : '') +
        (d.pinned ? '<span class="bdg pin">${D.deploy.badgePin}</span>' : '') +
        (d.spa ? '<span class="bdg">SPA</span>' : '')
      const life = d.pinned ? ${JSON.stringify(D.deploy.lifeForever)} : (d.expires_at ? ${JSON.stringify(D.deploy.lifeUntil)}.replace('{date}', fmtDate(d.expires_at)) : _t.statEmpty)
      return '<div class="drow">' +
        '<div class="dmain">' +
          '<div class="dtitle">' + esc(d.title || d.did) + ' ' + badges + '</div>' +
          '<a class="durl" href="' + d.url + '" target="_blank" rel="noopener">' + esc(d.url.replace('https://','').replace(/\\/$/,'')) + '</a>' +
        '</div>' +
        '<div class="dmeta">' +
          '<div><div class="dmv">' + fmtSize(d.size_bytes) + '</div><div class="dml">' + ${JSON.stringify(D.deploy.fileCount)}.replace('{n}', d.file_count) + '</div></div>' +
          '<div><div class="dmv">' + fmtDateTime(d.created_at) + '</div><div class="dml">' + life + '</div></div>' +
        '</div>' +
        '<div class="dact">' +
          '<button class="icon-btn" title="${D.deploy.titleCopy}" data-url="' + d.url + '" onclick="copyUrl(this)">⧉</button>' +
          '<button class="icon-btn" title="' + (d.pinned ? ${JSON.stringify(D.deploy.titleUnpin)} : ${JSON.stringify(D.deploy.titlePin)}) + '" data-did="' + d.did + '" data-pin="' + (d.pinned ? '0' : '1') + '" onclick="togglePin(this)">📌</button>' +
          '<button class="icon-btn danger" title="${D.deploy.titleDelete}" data-did="' + d.did + '" data-name="' + esc(d.title || d.did) + '" onclick="delDeploy(this)">✕</button>' +
        '</div>' +
      '</div>'
    }).join('')
    return '<div class="group">' +
      '<div class="ghead">' +
        '<span class="gname">' + esc(g.label || g.space_id) + '</span>' +
        '<span class="gspace">' + esc(g.space_id) + '.' + baseDomain + '</span>' +
        '<span class="gcount">' + ${JSON.stringify(D.deploy.deployCount)}.replace('{n}', g.deployments.length) + '</span>' +
      '</div>' + rows +
    '</div>'
  }).join('')
}

function copyText(t, ok, fail) {
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(t).then(ok, () => copyFallback(t, ok, fail))
  } else copyFallback(t, ok, fail)
}
function copyFallback(t, ok, fail) {
  const ta = document.createElement('textarea')
  ta.value = t
  ta.style.cssText = 'position:fixed;left:-999px;top:0;opacity:0'
  document.body.appendChild(ta); ta.focus(); ta.select()
  let copied = false
  try { copied = document.execCommand('copy') } catch {}
  ta.remove()
  copied ? ok() : fail()
}
function copyUrl(btn){ copyText(btn.dataset.url, () => toast(_t.linkCopied), () => toast(_t.copyFail)) }

// ── Custom domains ────────────────────────────────────────────────────────
async function loadDomains() {
  let data
  try { data = await (await api('/api/domains')).json() } catch { return }
  state.domains = data.domains || []
  state.domainMeta = { enabled: data.enabled, cname_target: data.cname_target, quota: data.quota || null }
  renderDomains()
  // Live-refresh the setup dialog's step checklist while it's open.
  const checkBtn = $('d-check-btn')
  if (checkBtn && checkBtn.dataset.id && $('ov-domain') && $('ov-domain').classList.contains('show')) {
    const b = state.domains.find(x => x.id === checkBtn.dataset.id)
    const el = $('d-steps-live')
    if (el) el.innerHTML = domainStepsHtml(b)
  }
  watchDomains()
}

function domainBadge(label, cls) {
  return '<span class="bdg ' + cls + '">' + esc(label) + '</span>'
}
function bindBadgeCls(s) { return s === 'active' ? 'ok' : s === 'unbinding' ? 'warn' : '' }
function dnsBadgeCls(s) { return s === 'ok' ? 'ok' : s === 'error' ? 'err' : '' }
function certBadgeCls(s) {
  if (s === 'deployed' || s === 'issued') return 'ok'
  if (s === 'failed' || s === 'expired') return 'err'
  if (s === 'queued' || s === 'issuing' || s === 'renewing') return 'warn'
  return ''
}
function domainErrText(b) {
  const code = b.dns_error_code || b.last_error_code
  if (!code) return ''
  return (DOM.errMap && DOM.errMap[code]) || code
}

// Every lifecycle state gets an explicit "what happens next" line — the user
// should never have to guess whether action is required.
function domainStatusLine(b) {
  const L = DOM
  if (b.status === 'unbinding') return L.stUnbinding
  if (b.site_state === 'deleted') return L.stSiteDeleted
  if (b.site_state === 'key_disabled') return L.stKeyDisabled
  if (b.site_state === 'expired') return L.stSiteExpired
  if (b.status === 'pending') return '' // the step checklist covers this state
  if (b.cert_status === 'queued') return L.stQueued
  if (b.cert_status === 'issuing') return L.stIssuing
  if (b.cert_status === 'renewing') return L.stRenewing
  if (b.cert_status === 'expired') return L.stCertExpired
  if (b.cert_status === 'failed') return L.stCertFailed
  if (b.cert_status === 'deployed') return L.stDeployed
  return ''
}

function renderDomains() {
  const el = $('domain-list')
  const btn = $('domain-add-btn')
  if (!state.domainMeta.enabled) {
    btn.style.display = 'none'
    el.innerHTML = '<div class="card"><h3>🌐</h3>' + esc(DOM.featureDisabled) + '</div>'
    return
  }
  btn.style.display = ''
  if (!state.domains.length) {
    el.innerHTML = '<div class="group"><div class="empty"><div class="e-ico">🌐</div><p>' + esc(DOM.emptyTitle) + '</p></div></div>'
    return
  }
  const rows = state.domains.map(b => {
    const siteBadge = b.site_state && b.site_state !== 'ok'
      ? domainBadge((DOM.siteStateMap && DOM.siteStateMap[b.site_state]) || b.site_state, 'warn') : ''
    const err = domainErrText(b)
    const errLine = err ? '<div style="font-size:11.5px;color:var(--red);margin-top:3px">' + esc(err) + '</div>' : ''
    const statusLine = domainStatusLine(b)
    // In-flight states get an animated spinner — visible progress, not dead text.
    const spinning = b.cert_status === 'queued' || b.cert_status === 'issuing' || b.cert_status === 'renewing'
    const statusHtml = statusLine ? '<div class="phint strow">' + (spinning ? '<span class="spin"></span>' : '') + esc(statusLine) + '</div>' : ''
    // Pending = ownership not proven yet. Show the exact records to add —
    // inline, always visible, copyable — so the user never has to hunt for
    // "what do I add".
    let pendingLine = ''
    if (b.status === 'pending') {
      // Verification values live 48h — show the countdown before it bites.
      let expiryNote = ''
      if (b.verification_expires_at) {
        const left = b.verification_expires_at - Date.now()
        if (left <= 0) {
          expiryNote = '<div class="phint" style="color:var(--red)">' + esc(DOM.verifyExpired) + '</div>'
        } else if (left < 24 * 3600_000) {
          const h = Math.floor(left / 3600_000), m = Math.floor((left % 3600_000) / 60_000)
          const t = h > 0 ? h + 'h ' + m + 'm' : m + 'm'
          const urgent = left < 2 * 3600_000
          expiryNote = '<div class="phint"' + (urgent ? ' style="color:var(--red)"' : '') + '>' + esc(DOM.verifyExpires).replace('{t}', t) + '</div>'
        }
      }
      let lastMini = ''
      if (b.last_check_at) {
        const ago = Math.max(0, Math.round((Date.now() - new Date(b.last_check_at).getTime()) / 60_000))
        lastMini = ' · ' + esc(DOM.lastCheck.replace('{t}', ago >= 1 ? ago + ' 分钟前' : '刚刚'))
      }
      // Compact row: one-line state + the setup dialog as the single entry —
      // the full per-field records and step checklist live in the dialog
      // (one binding at a time, full width, prominent copy buttons).
      pendingLine =
        expiryNote +
        '<div class="phint">' + esc(DOM.pendingHint) + lastMini + '</div>' +
        '<button class="btn-mini" data-id="' + esc(b.id) + '" onclick="openDomainSetup(this)">' + esc(DOM.viewDnsSetup) + '</button>'
    }
    const expiry = b.cert_expires_at ? fmtDate(b.cert_expires_at) : DOM.certNever
    // Custom domain is clickable only once its cert is actually serving (443);
    // the platform source URL is always up, so it stays always clickable.
    const hostHtml = b.cert_status === 'deployed'
      ? '<a class="dlink" href="https://' + esc(b.hostname) + '" target="_blank" rel="noopener noreferrer" title="' + esc(DOM.openCustom) + '">' + esc(b.hostname) + '<span class="lk">↗</span></a>'
      : esc(b.hostname)
    const siteHtml = b.site_url
      ? '<a class="dlink" href="' + esc(b.site_url) + '" target="_blank" rel="noopener noreferrer" title="' + esc(DOM.openSite) + '"><span class="durl">' + esc(b.title || b.did) + '</span><span class="lk">↗</span></a>'
      : '<span class="durl">' + esc(b.title || b.did) + '</span>'
    const actions =
      '<button class="icon-btn" title="' + esc(DOM.titleCheck) + '" data-id="' + esc(b.id) + '" onclick="checkDomain(this)">⟳</button>' +
      (b.cert_status === 'failed' ? '<button class="btn-mini" data-id="' + esc(b.id) + '" onclick="retryDomain(this)">' + esc(DOM.btnRetry) + '</button>' : '') +
      (b.status === 'pending' ? '<button class="icon-btn" title="' + esc(DOM.titleRotate) + '" data-id="' + esc(b.id) + '" data-host="' + esc(b.hostname) + '" onclick="rotateDomain(this)">🔑</button>' : '') +
      (b.status !== 'unbinding' ? '<button class="icon-btn danger" title="' + esc(DOM.titleUnbind) + '" data-id="' + esc(b.id) + '" data-name="' + esc(b.hostname) + '" onclick="unbindDomain(this)">✕</button>' : '')
    return '<div class="drow">' +
      '<div class="dmain">' +
        '<div class="dtitle" style="font-family:\\'SF Mono\\',ui-monospace,monospace">' + hostHtml + ' ' + siteBadge + '</div>' +
        siteHtml + errLine + statusHtml + pendingLine +
      '</div>' +
      '<div class="dmeta">' +
        '<div style="display:flex;gap:5px;flex-wrap:wrap;justify-content:flex-end;max-width:300px">' +
          domainBadge((DOM.bindMap && DOM.bindMap[b.status]) || b.status, bindBadgeCls(b.status)) +
          domainBadge('DNS ' + ((DOM.dnsMap && DOM.dnsMap[b.dns_status]) || b.dns_status), dnsBadgeCls(b.dns_status)) +
          domainBadge((DOM.certMap && DOM.certMap[b.cert_status]) || b.cert_status, certBadgeCls(b.cert_status)) +
        '</div>' +
        '<div><div class="dmv">' + expiry + '</div><div class="dml">' + esc(DOM.certExpiry) + '</div></div>' +
      '</div>' +
      '<div class="dact">' + actions + '</div>' +
    '</div>'
  }).join('')
  el.innerHTML = '<div class="group">' + rows + '</div>'
}

// Wizard position marker: current step highlighted (orange), earlier steps
// get a green check — the user always knows which stage they are in.
function setWizard(n) {
  for (let i = 1; i <= 3; i++) {
    const el = $('wiz-' + i)
    if (!el) continue
    el.classList.toggle('active', i === n)
    el.classList.toggle('done', i < n)
    const wn = el.querySelector('.wn')
    if (wn) wn.textContent = i < n ? '✓' : String(i)
  }
}

// Step checklist HTML for one pending binding — rendered inside the setup
// dialog (and refreshed there by loadDomains while the dialog is open).
function domainStepsHtml(b) {
  if (!b || !b.dns_records) return ''
  if (b.status !== 'pending') {
    // Auto-check pushed the binding through while the dialog was open —
    // show step 3 as done instead of an empty checklist.
    const done = b.cert_status === 'deployed'
    setWizard(3)
    return '<div class="stline"><span class="st-ok">✓</span><span>' + esc(done ? DOM.stepAllDone : DOM.stepVerified) + '</span></div>'
  }
  // Step-by-step checklist: each record shows its live detection state so
  // the user always knows what is done, what failed, and what is left.
  const mark = st => st === 'ok' ? '<span class="st-ok">✓</span>' : st === 'error' ? '<span class="st-err">✗</span>' : '<span class="st-wait">○</span>'
  const stepErr = (st, code) => {
    if (st !== 'error' || !code) return ''
    // Expired values get an action, not just a dead end.
    if (code === 'VERIFICATION_EXPIRED') return '<span class="st-msg">' + esc(DOM.stepTxtExpired) + '</span>'
    // "Not found" right after adding usually means DNS caching, not a
    // mistake — say so, or users will re-do the record over and over.
    if (code === 'TXT_NOT_FOUND' || code === 'DNS_CNAME_MISSING') return '<span class="st-msg">' + esc(DOM.stepPropagating) + '</span>'
    return '<span class="st-msg">' + esc((DOM.errMap && DOM.errMap[code]) || code) + '</span>'
  }
  const st1 = b.dns_status, st2 = b.txt_status || 'pending'
  let lastCheckLine = ''
  if (b.last_check_at) {
    const ago = Math.max(0, Math.round((Date.now() - new Date(b.last_check_at).getTime()) / 60_000))
    lastCheckLine = '<div class="stline lastcheck"><span class="st-wait">·</span><span>' + esc(DOM.lastCheck.replace('{t}', ago >= 1 ? ago + ' 分钟前' : '刚刚')) + '</span></div>'
  }
  return '<div class="steps-live">' +
    '<div class="stline">' + mark(st1) + '<span>' + (st1 === 'ok' ? esc(DOM.stepCnameOk) : esc(DOM.stepCnameWait) + stepErr(st1, b.dns_error_code)) + '</span></div>' +
    '<div class="stline">' + mark(st2) + '<span>' + (st2 === 'ok' ? esc(DOM.stepTxtOk) : esc(DOM.stepTxtWait) + stepErr(st2, b.txt_error_code)) + '</span></div>' +
    '<div class="stline"><span class="st-wait">○</span><span>' + esc(DOM.stepAuto) + '</span></div>' +
    lastCheckLine +
  '</div>'
}

let sitePick = { sites: [], chosen: null, hover: 0, view: [] }

function openDomainAdd() {
  $('d-err').style.display = 'none'
  setWizard(1)
  // Populate the site picker from the deployments already loaded.
  const sites = []
  const seen = {}
  for (const g of state.groups) for (const d of g.deployments) {
    if (seen[d.did]) continue
    if (!d.pinned && d.expires_at && new Date(d.expires_at).getTime() <= Date.now()) continue
    seen[d.did] = true
    sites.push({ did: d.did, title: d.title || d.did })
  }
  sitePick = { sites, chosen: null, hover: 0, view: [] }
  const inp = $('d-site')
  inp.value = ''
  inp.disabled = !sites.length
  $('d-btn').disabled = !sites.length
  if (!sites.length) {
    $('d-err').textContent = _t.deployPlayground
    $('d-err').style.display = ''
  }
  $('d-host').value = ''
  $('domain-step-form').style.display = ''
  $('domain-step-records').style.display = 'none'
  $('ov-domain').classList.add('show')
  setTimeout(() => inp.focus(), 50)
}

// Fuzzy site picker: substring match on title AND did, case-insensitive.
// Keyboard: ↑↓ to move, Enter to pick, Escape to dismiss.
function renderSiteList(q) {
  const list = $('d-site-list')
  const s = (q || '').trim().toLowerCase()
  sitePick.view = sitePick.sites.filter(x => !s || x.title.toLowerCase().includes(s) || x.did.toLowerCase().includes(s))
  sitePick.hover = 0
  list.innerHTML = sitePick.view.length
    ? sitePick.view.map((x, i) =>
        '<div class="site-item' + (i === 0 ? ' on' : '') + '" onmousedown="pickSite(' + i + ');return false">' +
        '<span>' + esc(x.title) + '</span><span class="sid">' + esc(x.did) + '</span></div>').join('')
    : '<div class="site-empty">' + esc(DOM.siteNoMatch) + '</div>'
  list.style.display = ''
}

function pickSite(i) {
  const x = sitePick.view[i]
  if (!x) return
  sitePick.chosen = x.did
  $('d-site').value = x.title + ' (' + x.did + ')'
  $('d-site-list').style.display = 'none'
  $('d-host').focus()
}

function closeSiteListSoon() { setTimeout(() => { $('d-site-list').style.display = 'none' }, 150) }

function siteKey(e) {
  const list = $('d-site-list')
  if (list.style.display === 'none') {
    if (e.key === 'ArrowDown' || e.key === 'Enter') { renderSiteList($('d-site').value); e.preventDefault() }
    return
  }
  if (e.key === 'Escape') { list.style.display = 'none'; return }
  if (!sitePick.view.length) return
  if (e.key === 'ArrowDown') { sitePick.hover = Math.min(sitePick.hover + 1, sitePick.view.length - 1); e.preventDefault() }
  else if (e.key === 'ArrowUp') { sitePick.hover = Math.max(sitePick.hover - 1, 0); e.preventDefault() }
  else if (e.key === 'Enter') { pickSite(sitePick.hover); e.preventDefault(); return }
  else return
  list.querySelectorAll('.site-item').forEach((el, i) => el.classList.toggle('on', i === sitePick.hover))
}

function showDomainRecords(d) {
  // Field shapes differ by entry path: the create-binding API nests records
  // under d.dns, while rotate/openDomainSetup pass them flat — normalize.
  const dns = d.dns || d
  const cnameFull = dns.cname_record || d.hostname
  const txtFull = dns.txt_record || ('_pagefire-verification.' + d.hostname)
  // Zone-relative host: what Aliyun/Tencent consoles ask for in the "主机记录"
  // box (the FQDN minus the registrable suffix). Edge cases (multi-label
  // public suffixes) are covered by also showing the full record name.
  const rel = f => { const p = f.split('.'); return p.length > 2 ? p.slice(0, -2).join('.') : f }
  $('d-records-sub').textContent = d.hostname
  $('d-cname-host').textContent = rel(cnameFull)
  $('d-cname-full').textContent = cnameFull
  $('d-cname-value').textContent = dns.cname_value || dns.cname_target || state.domainMeta.cname_target
  $('d-txt-host').textContent = rel(txtFull)
  $('d-txt-full').textContent = txtFull
  $('d-txt-value').textContent = dns.txt_value
  const checkBtn = $('d-check-btn')
  checkBtn.dataset.id = d.id || ''
  checkBtn.disabled = !d.id
  const b = d.id ? state.domains.find(x => x.id === d.id) : null
  $('d-steps-live').innerHTML = domainStepsHtml(b)
  setWizard(b && b.status === 'pending' ? 2 : 3)
  $('domain-step-form').style.display = 'none'
  $('domain-step-records').style.display = ''
  // Called from the list row too, where the dialog is closed — always show.
  $('ov-domain').classList.add('show')
}

// Re-open the setup dialog for a pending binding straight from the list row.
// The row may be stale (auto-check advances bindings every 5 min) — if the
// binding already moved on, say so and refresh instead of doing nothing.
function openDomainSetup(btn) {
  const b = state.domains.find(x => x.id === btn.dataset.id)
  if (!b) { toast(_t.opFail, true); loadDomains(); return }
  if (b.status !== 'pending' || !b.dns_records) {
    toast(_t.alreadyVerified, true); loadDomains(); return
  }
  showDomainRecords(Object.assign({ id: b.id, hostname: b.hostname }, b.dns_records))
}

function finishDomainAdd() { closeModal('ov-domain'); loadDomains() }

async function addDomain() {
  const err = $('d-err'); err.style.display = 'none'
  const did = sitePick.chosen
  const hostname = $('d-host').value.trim()
  if (!did) { err.textContent = DOM.sitePickNeeded; err.style.display = ''; return }
  if (!hostname) return
  const btn = $('d-btn'); btn.disabled = true; btn.textContent = ${JSON.stringify(D.modal.btnDomainAdding)}
  try {
    const r = await api('/api/domains', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ did, hostname }) })
    const d = await r.json()
    if (!r.ok) { err.textContent = d.error || _t.opFail; err.style.display = '' }
    else { toast(_t.domainAdded); showDomainRecords(d); loadDomains() }
  } catch { err.textContent = _t.networkError; err.style.display = '' }
  btn.disabled = false; btn.textContent = ${JSON.stringify(D.modal.btnDomainNext)}
}

async function checkDomain(btn) {
  const id = btn.dataset.id
  const idle = btn.classList.contains('btn-mini') ? DOM.btnCheckNow : '⟳'
  btn.textContent = DOM.checking; btn.disabled = true
  try {
    const r = await api('/api/domains/' + encodeURIComponent(id) + '/check', { method:'POST' })
    const d = await r.json()
    if (r.ok) {
      // Result-semantics toast: success, partial, or which record failed —
      // never a generic "done" that contradicts the checklist below it.
      if (d.txtOk && d.dnsOk) {
        toast(d.issuance_queued || d.issuanceQueued ? _t.certQueued : _t.domainCheckOk)
      } else {
        const parts = []
        if (!d.dnsOk) parts.push(_t.dnsNotOk + ((DOM.errMap && DOM.errMap[d.dnsCode]) || d.dnsCode || ''))
        if (!d.txtOk) parts.push(_t.txtNotOk + ((DOM.errMap && DOM.errMap[d.txtCode]) || d.txtCode || ''))
        toast(parts.join('；'), true)
      }
      loadDomains()
    }
    else { toast((d.error || _t.domainCheckFail) + (d.code ? ' (' + d.code + ')' : ''), true); btn.textContent = idle; btn.disabled = false }
  } catch { toast(_t.networkError, true); btn.textContent = idle; btn.disabled = false }
}

async function retryDomain(btn) {
  const id = btn.dataset.id
  const idle = btn.classList.contains('btn-mini') ? DOM.btnRetry : '⚡'
  btn.textContent = DOM.retrying; btn.disabled = true
  try {
    const r = await api('/api/domains/' + encodeURIComponent(id) + '/retry', { method:'POST' })
    const d = await r.json()
    if (r.ok) { toast(_t.domainRetried); loadDomains() }
    else { toast(d.error || _t.opFail, true); btn.textContent = idle; btn.disabled = false }
  } catch { toast(_t.networkError, true); btn.textContent = idle; btn.disabled = false }
}

async function rotateDomain(btn) {
  const id = btn.dataset.id, hostname = btn.dataset.host
  btn.textContent = '⏳'; btn.disabled = true
  try {
    const r = await api('/api/domains/' + encodeURIComponent(id) + '/rotate', { method:'POST' })
    const d = await r.json()
    if (r.ok) {
      // Re-fetch so the INLINE record card shows the NEW value too — copying
      // a stale value from the row would never verify.
      showDomainRecords({ id, hostname, txt_record: d.txt_record, txt_value: d.txt_value }); toast(_t.verifyRotated); loadDomains()
    }
    else toast(d.error || _t.opFail, true)
  } catch { toast(_t.networkError, true) }
  btn.textContent = '🔑'; btn.disabled = false
}

async function unbindDomain(btn) {
  const id = btn.dataset.id, name = btn.dataset.name
  if (!confirm(_t.unbindConfirm.replace('{name}', name))) return
  btn.disabled = true
  try {
    const r = await api('/api/domains/' + encodeURIComponent(id), { method:'DELETE' })
    if (r.ok) { toast(_t.domainUnbound); loadDomains() }
    else {
      const d = await r.json().catch(() => ({}))
      toast(d.error || _t.opFail)
      btn.disabled = false
    }
  } catch { toast(_t.networkError); btn.disabled = false }
}

async function togglePin(btn){
  const did = btn.dataset.did, pin = btn.dataset.pin === '1'
  btn.disabled = true
  const r = await api('/api/deployments/' + encodeURIComponent(did) + '/pin', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ pinned: pin }) })
  if (r.ok) { toast(pin ? _t.pinSet : _t.pinUnset); loadKeys(); loadDeployments() }
  else { toast(_t.opFail); btn.disabled = false }
}
async function delDeploy(btn){
  const did = btn.dataset.did, name = btn.dataset.name
  if (!confirm(_t.deleteConfirm.replace('{name}', name))) return
  const r = await api('/api/deployments/' + encodeURIComponent(did), { method:'DELETE' })
  if (r.ok) { toast(_t.deleted); loadKeys(); loadDeployments() }
}

function openCreate() {
  $('c-err').style.display = 'none'
  $('c-label').value = ''; $('c-space').value = ''
  $('c-preview').textContent = '<space_id>.' + baseDomain
  $('ov-create').classList.add('show')
  setTimeout(() => $('c-label').focus(), 50)
}
$('c-space').addEventListener('input', e => {
  const v = e.target.value.trim()
  $('c-preview').textContent = (v || '<space_id>') + '.' + baseDomain
})
function closeModal(id) { $(id).classList.remove('show') }

async function createKey() {
  const btn = $('c-btn'); const err = $('c-err')
  err.style.display = 'none'; btn.disabled = true; btn.textContent = ${JSON.stringify(D.modal.btnCreating)}
  const body = { label: $('c-label').value.trim(), space_id: $('c-space').value.trim() }
  try {
    const r = await api('/api/keys', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body) })
    const d = await r.json()
    if (!r.ok) { err.textContent = d.error || _t.createFail; err.style.display = '' }
    else {
      closeModal('ov-create')
      state.lastCreatedKeyId = d.id || null
      $('r-token').textContent = d.token
      $('r-space').textContent = d.space_id + '.' + baseDomain
      $('ov-reveal').classList.add('show')
    }
  } catch { err.textContent = _t.networkError; err.style.display = '' }
  btn.disabled = false; btn.textContent = ${JSON.stringify(D.modal.btnCreate)}
}

// ── mcp.json download ─────────────────────────────────────────────────────
async function downloadMcpConfig(btn) {
  const id = btn.dataset.id
  btn.disabled = true
  try {
    const r = await api('/api/keys/' + encodeURIComponent(id) + '/mcp-config')
    if (!r.ok) {
      const d = await r.json().catch(() => ({}))
      toast(d.error || _t.opFail); btn.disabled = false; return
    }
    saveMcpJson(await r.blob())
    toast(_t.mcpJsonHint)
  } catch { toast(_t.networkError) }
  btn.disabled = false
}
async function downloadFromReveal() {
  const btn = $('r-download')
  btn.disabled = true
  try {
    const r = await api('/api/keys/' + encodeURIComponent(state.lastCreatedKeyId) + '/mcp-config')
    if (!r.ok) {
      const d = await r.json().catch(() => ({}))
      toast(d.error || _t.opFail); btn.disabled = false; return
    }
    saveMcpJson(await r.blob())
    toast(_t.mcpJsonHint)
  } catch { toast(_t.networkError) }
  btn.disabled = false
}
function saveMcpJson(blob) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = 'mcp.json'
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 4000)
}
function closeReveal() { closeModal('ov-reveal'); loadKeys() }
function copyTok() { copyText($('r-token').textContent, () => toast(_t.copied), () => toast(_t.copyFail)) }

// DNS-record copy buttons in the bind dialog (CNAME / TXT values).
function copyDomainRecord(elId) { copyText($(elId).textContent, () => toast(_t.copied), () => toast(_t.copyFail, true)) }

// Copy from a data-copy attribute (inline record rows).
function copyDataAttr(btn) { copyText(btn.dataset.copy, () => toast(_t.copied), () => toast(_t.copyFail)) }

// Auto-refresh while anything is in flight (pending verification / cert being
// issued) so states move on their own — the user never wonders "what now".
// Issuance is short-lived, so queued/issuing polls faster (8s) than the
// 20s DNS-wait cadence.
let watchTimer = null
let watchRounds = 0
function needsWatch(ds) {
  return ds.some(b => b.status === 'pending' || b.cert_status === 'queued' || b.cert_status === 'issuing')
}
function watchDomains() {
  if (!needsWatch(state.domains)) { watchRounds = 0; return }
  if (watchTimer || watchRounds >= 90) return // stop after ~15-25 min of no change
  const fast = state.domains.some(b => b.cert_status === 'queued' || b.cert_status === 'issuing')
  watchTimer = setTimeout(() => {
    watchTimer = null
    watchRounds++
    loadDomains()
  }, fast ? 8000 : 20000)
}

let spaceEditId = null
function openSpaceEdit(btn) {
  spaceEditId = btn.dataset.id
  $('s-err').style.display = 'none'
  $('s-input').value = btn.dataset.sid
  $('s-preview').textContent = btn.dataset.sid + '.' + baseDomain
  $('ov-space').classList.add('show')
  setTimeout(() => $('s-input').focus(), 50)
}
$('s-input').addEventListener('input', e => {
  const v = e.target.value.trim()
  $('s-preview').textContent = (v || '<space_id>') + '.' + baseDomain
})
async function saveSpaceId() {
  const err = $('s-err'); err.style.display = 'none'
  const sid = $('s-input').value.trim()
  const btn = $('s-btn'); btn.disabled = true; btn.textContent = ${JSON.stringify(D.modal.btnSaving)}
  try {
    const r = await api('/api/keys/' + spaceEditId + '/space-id', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ space_id: sid }) })
    const d = await r.json()
    if (r.ok) { closeModal('ov-space'); toast(_t.spaceUpdated); loadKeys(); loadDeployments() }
    else { err.textContent = d.error || _t.saveFail; err.style.display = '' }
  } catch { err.textContent = _t.networkError; err.style.display = '' }
  btn.disabled = false; btn.textContent = ${JSON.stringify(D.modal.btnSave)}
}

async function revoke(btn) {
  const id = btn.dataset.id, name = btn.dataset.label
  if (!confirm(_t.revokeConfirm.replace('{name}', name))) return
  const r = await api('/api/keys/' + id, { method:'DELETE' })
  if (r.ok) { toast(_t.revoked); loadKeys(); loadDeployments() }
}
async function testKey(id, btn) {
  const prev = btn.textContent; btn.textContent = '⏳'; btn.disabled = true
  try {
    const r = await api('/api/keys/' + id + '/test', { method:'POST' })
    const d = await r.json()
    if (r.ok && d.ok) toast(_t.mcpOk.replace('{n}', d.deployment_count))
    else toast(_t.mcpFail)
  } catch { toast(_t.testFail) }
  btn.textContent = prev; btn.disabled = false
}
async function changePassword() {
  const err = $('pw-err'); err.style.display = 'none'
  const cur = $('pw-cur').value, nw = $('pw-new').value, cf = $('pw-cf').value
  if (nw.length < 6) { err.textContent = _t.pwTooShort; err.style.display = ''; return }
  if (nw !== cf) { err.textContent = _t.pwMismatch; err.style.display = ''; return }
  const btn = $('pw-btn'); btn.disabled = true; btn.textContent = _t.btnUpdating
  try {
    const r = await api('/api/account/password', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ current: cur, new: nw }) })
    const d = await r.json()
    if (r.ok) { toast(_t.pwUpdated); $('pw-cur').value = ''; $('pw-new').value = ''; $('pw-cf').value = '' }
    else { err.textContent = d.error || _t.updateFail; err.style.display = '' }
  } catch { err.textContent = _t.networkError; err.style.display = '' }
  btn.disabled = false; btn.textContent = ${JSON.stringify(D.account.btnUpdatePw)}
}
async function logout() { await api('/api/logout', { method:'POST' }); location.href = '${lang === 'en' ? '/en' : '/'}' }

document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeModal('ov-create'); closeModal('ov-reveal'); closeModal('ov-space'); closeModal('ov-domain') } })
init()
</script>
</body>
</html>`
}
