const vscode = require('vscode');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, exec } = require('child_process');

let server = null;
let port = null;
let serverReady = null;
let pendingReload = false;

const DEVICES = [
  { name: 'Responsive',          w: 0,    h: 0    },
  { name: 'iPhone SE',           w: 375,  h: 667  },
  { name: 'iPhone 14',           w: 390,  h: 844  },
  { name: 'iPhone 16 Pro',       w: 440,  h: 956  },
  { name: 'Pixel 7',             w: 412,  h: 915  },
  { name: 'Pixel 9 Pro',         w: 393,  h: 873  },
  { name: 'Galaxy S24',          w: 360,  h: 780  },
  { name: 'Galaxy Z Fold5',      w: 344,  h: 882  },
  { name: 'OnePlus 12',          w: 450,  h: 1000 },
  { name: 'Xiaomi 14',           w: 390,  h: 844  },
  { name: 'Huawei P60',          w: 393,  h: 852  },
  { name: 'iPad Mini',           w: 744,  h: 1133 },
  { name: 'iPad Pro 13"',        w: 1024, h: 1366 },
  { name: 'Surface Pro',         w: 1440, h: 960  },
  { name: 'Custom...',           w: -1,   h: -1   },
];

function activate(context) {
  startServer(vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath || __dirname);
  setTimeout(() => makeTopmost(), 50);

  context.subscriptions.push(
    vscode.commands.registerCommand('floatingMobilePreview.start', startPreview)
  );
}

async function startPreview() {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    return vscode.window.showErrorMessage('Open an HTML file first');
  }

  const filePath = editor.document.uri.fsPath;
  if (!filePath.toLowerCase().endsWith('.html')) {
    return vscode.window.showErrorMessage('Open an HTML file to preview');
  }

  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath;
  if (!workspaceRoot) {
    return vscode.window.showErrorMessage('Open a workspace folder first');
  }

  await waitForServer();

  const relativePath = '/' + path.relative(workspaceRoot, filePath).replace(/\\/g, '/');
  launchWindow(relativePath);
}

function waitForServer() {
  if (port) return Promise.resolve();
  return new Promise(resolve => {
    const check = setInterval(() => {
      if (port) { clearInterval(check); resolve(); }
    }, 30);
  });
}

function startServer(root) {
  if (server) return;
  server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const p = u.pathname;

    if (p === '/__preview') {
      return servePreview(res, u.searchParams.get('file') || '/index.html');
    }

    if (p === '/__reload-check') {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': '*' });
      res.end(pendingReload ? '1' : '0');
      pendingReload = false;
      return;
    }

    const filePath = path.join(root, decodeURIComponent(p));
    fs.readFile(filePath, (err, data) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      const ext = path.extname(filePath).toLowerCase();
      const mime = {
        '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript',
        '.mjs': 'application/javascript', '.json': 'application/json',
        '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
        '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp',
        '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
        '.ttf': 'font/ttf', '.pdf': 'application/pdf', '.xml': 'application/xml',
        '.txt': 'text/plain', '.map': 'application/json',
      }[ext] || 'application/octet-stream';

      if (ext === '.html') {
        let content = data.toString();
        if (content.includes('</body>')) {
          content = content.replace('</body>', `<script>setInterval(function(){var x=new XMLHttpRequest;x.open('GET','/__reload-check',true);x.onload=function(){if(x.responseText==='1')location.reload()};x.send()},800)</script></body>`);
        }
        res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-cache' });
        res.end(content);
      } else {
        const cache = ext.match(/\.(png|jpg|jpeg|gif|svg|webp|ico|woff2?|ttf)$/i)
          ? { 'Cache-Control': 'max-age=3600' } : { 'Cache-Control': 'no-cache' };
        res.writeHead(200, { 'Content-Type': mime, ...cache });
        res.end(data);
      }
    });
  });

  server.listen(0, '127.0.0.1', () => {
    port = server.address().port;
  });
}

function launchWindow(relativePath) {
  const url = `http://127.0.0.1:${port}/__preview?file=${relativePath}`;
  const chromePath = findChrome();
  const browser = chromePath || findEdge();
  if (!browser) {
    return vscode.window.showErrorMessage('Chrome or Edge not found on this system');
  }

  spawn(browser, [`--app=${url}`], { detached: true, stdio: 'ignore' });

  let attempts = 0;
  const iv = setInterval(() => {
    attempts++;
    if (attempts > 150) { clearInterval(iv); return; }
    makeTopmost(found => { if (found) clearInterval(iv); });
  }, 100);
  makeTopmost(found => { if (found) clearInterval(iv); });

  vscode.workspace.onDidSaveTextDocument(doc => {
    if (doc.uri.fsPath.endsWith('.html')) pendingReload = true;
  });
}

function servePreview(res, filePath) {
  const deviceOpts = DEVICES.map((d, i) => {
    if (d.w === 0) return `<option value="${i}" selected>${d.name}</option>`;
    if (d.w === -1) return `<option value="${i}">${d.name}</option>`;
    return `<option value="${i}">${d.name} (${d.w}&times;${d.h})</option>`;
  }).join('');

  const dJson = JSON.stringify(DEVICES);

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>Sticky Live Preview</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{height:100%;overflow:hidden}
body{display:flex;flex-direction:column;background:#e0e0e0;font-family:-apple-system,BlinkMacSystemFont,sans-serif}
body::before{content:'';position:fixed;inset:0;background-image:linear-gradient(rgba(0,0,0,.06) 1px,transparent 1px),linear-gradient(90deg,rgba(0,0,0,.06) 1px,transparent 1px);background-size:20px 20px;pointer-events:none;z-index:0}
.tbar,.wrap{position:relative;z-index:1}
.tbar{display:flex;align-items:center;gap:5px;padding:4px 10px;background:#2a2a2a;flex-shrink:0;min-height:30px}
.tbar select{padding:2px 5px;border:1px solid #444;border-radius:3px;font-size:11px;background:#1a1a1a;color:#bbb;cursor:pointer}
.tbar button{padding:2px 7px;border:1px solid #444;border-radius:3px;background:#1a1a1a;color:#bbb;cursor:pointer;font-size:11px;line-height:1.5}
.tbar button:hover{background:#333}
.tbar .dim{display:flex;align-items:center;gap:4px;padding:0 6px;color:#888;font-size:11px;white-space:nowrap;flex-shrink:0}
.tbar .dim input{width:40px;padding:1px 3px;border:1px solid #555;border-radius:2px;background:#1a1a1a;color:#bbb;font-size:10px;text-align:center}
.tbar .dim input:focus{outline:none;border-color:#c9ff47}
.tbar .dim .dim-label{color:#666;min-width:50px;text-align:center}
.tbar .url{flex:1;min-width:0;padding:2px 6px;font-size:11px;color:#555;background:#111;border-radius:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.5}
.wrap{flex:1;display:flex;align-items:flex-start;justify-content:center;overflow:auto;padding:12px}
.wrap .pg{flex-shrink:0;box-shadow:0 2px 24px rgba(0,0,0,.18);background:#fff}
.wrap iframe{border:none;display:block;background:#fff;height:100%}
.loading{position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);text-align:center;color:#999;z-index:10;background:rgba(0,0,0,.7);padding:20px 30px;border-radius:8px;font-size:13px}
.spinner{width:22px;height:22px;border:2px solid #555;border-top-color:#c9ff47;border-radius:50%;animation:s .8s linear infinite;margin:0 auto 8px}
@keyframes s{to{transform:rotate(360deg)}}
</style>
</head>
<body>
<div class="tbar">
  <select id="devSel">${deviceOpts}</select>
  <button id="refBtn">&#x21bb;</button>
  <span class="dim" id="dim">
    <span class="dim-label" id="dimLbl">&#x2194; 390&times;844</span>
    <input type="number" id="custW" min="200" max="4000" style="display:none">
    <span id="custX" style="display:none">&times;</span>
    <input type="number" id="custH" min="200" max="4000" style="display:none">
  </span>
  <span class="url" id="urlBar">${filePath}</span>
</div>
<div class="wrap" id="wrap">
  <div class="pg" id="pg">
    <iframe id="frm"></iframe>
  </div>
</div>
<div class="loading" id="load"><div class="spinner"></div><div>Loading page...</div></div>
<script>
var devices=${dJson};
var frame=document.getElementById('frm');
var pg=document.getElementById('pg');
var load=document.getElementById('load');
var sel=document.getElementById('devSel');
var urlBar=document.getElementById('urlBar');
var dimLbl=document.getElementById('dimLbl');
var custW=document.getElementById('custW');
var custH=document.getElementById('custH');
var custX=document.getElementById('custX');
var wrap=document.getElementById('wrap');
var curFile='${filePath}';
var isResponsive=true;
var isCustom=false;
var isLoading=true;
var resizeTimer=null;

frame.addEventListener('load',function(){load.style.display='none';isLoading=false});

function loadFile(f){curFile=f;urlBar.textContent=f;load.style.display='block';isLoading=true;frame.src=f}

function showDim(w,h){
  if(isCustom){dimLbl.style.display='none';custW.style.display='';custX.style.display='';custH.style.display=''}
  else if(isResponsive){dimLbl.style.display='';dimLbl.innerHTML='&#x2194; '+w+'&times;'+h;custW.style.display='none';custX.style.display='none';custH.style.display='none'}
  else{dimLbl.style.display='';dimLbl.innerHTML=devices[+sel.value].name+' ('+w+'&times;'+h+')';custW.style.display='none';custX.style.display='none';custH.style.display='none'}
}

function setWidth(w){
  if(w===0){w=wrap.clientWidth-24;isResponsive=true;isCustom=false}
  else if(w===-1){isResponsive=false;isCustom=true;return}
  else{isResponsive=false;isCustom=false}
  pg.style.width=w+'px';pg.style.height='100%';frame.style.width=w+'px';frame.style.height='100%'
  showDim(w,Math.floor(wrap.clientHeight-24))
}

function resizeWindow(w,h){
  var cw=window.outerWidth-window.innerWidth;
  var ch=window.outerHeight-window.innerHeight;
  window.resizeTo(w+24+cw,h+54+ch)
}

function applyCustom(){var w=+custW.value||390;var h=+custH.value||844;setWidth(w);showDim(w,h);pg.style.height=h+'px';frame.style.height=h+'px';resizeWindow(w,h)}

sel.addEventListener('change',function(){
  var d=devices[+sel.value];
  if(d.w===-1){isCustom=true;setWidth(-1);dimLbl.style.display='none';custW.style.display='';custX.style.display='';custH.style.display='';custW.focus();return}
  isCustom=false;custW.style.display='none';custX.style.display='none';custH.style.display='none'
  setWidth(d.w);
  if(d.w>0)resizeWindow(d.w,d.h)
});

custW.addEventListener('input',applyCustom);
custH.addEventListener('input',applyCustom);

document.getElementById('refBtn').onclick=function(){loadFile(curFile)};

loadFile(curFile);
setWidth(devices[0].w);
resizeWindow(480, 700);

window.addEventListener('resize',function(){
  if(isResponsive){var w=wrap.clientWidth-24;pg.style.width=w+'px';frame.style.width=w+'px';showDim(w,Math.floor(wrap.clientHeight-24))}
  else if(!isCustom){pg.style.height='100%';frame.style.height='100%'}
});

setInterval(function(){var x=new XMLHttpRequest;x.open('GET','/__reload-check',true);x.onload=function(){if(x.responseText==='1'){loadFile(curFile)}};x.send()},800);
setTimeout(function(){if(isLoading){load.style.display='none'}},5000);
</script>
</body>
</html>`;

  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-cache' });
  res.end(html);
}

function findChrome() {
  const paths = [
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env.PROGRAMFILES || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ];
  for (const p of paths) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function findEdge() {
  const paths = [
    path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.PROGRAMFILES || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ];
  for (const p of paths) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function makeTopmost(cb) {
  const tmpFile = path.join(os.tmpdir(), 'fm-topmost.ps1');
  if (!fs.existsSync(tmpFile)) {
    fs.writeFileSync(tmpFile, `Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public class WH {
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  static readonly IntPtr T = new IntPtr(-1);
  const uint N = 3;
  public static bool Go() {
    foreach (var p in Process.GetProcesses()) {
      if ((p.ProcessName == "chrome" || p.ProcessName == "msedge") && p.MainWindowTitle.Contains("Sticky Live Preview") && p.MainWindowHandle != IntPtr.Zero) {
        SetWindowPos(p.MainWindowHandle, T, 0, 0, 0, 0, N); return true;
      }
    }
    return false;
  }
}
'@; if ([WH]::Go()) { write-output "1" }`, 'utf8');
  }
  exec(`powershell -NoProfile -ExecutionPolicy Bypass -File "${tmpFile}"`, (err, stdout) => {
    if (cb) cb(stdout && stdout.includes('1'));
  });
}

function deactivate() {
  if (server) { server.close(); server = null; }
  port = null;
  pendingReload = false;
}

module.exports = { activate, deactivate };
