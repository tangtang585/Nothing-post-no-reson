(() => {
 const term = new Terminal({cursorBlink:true,convertEol:true,fontFamily:'ui-monospace,monospace',fontSize:13,scrollback:3000,theme:{background:'#080d12',foreground:'#dce7e3',cursor:'#54e3a0'}});
 const fit = new FitAddon.FitAddon(); term.loadAddon(fit); term.open(document.getElementById('terminal')); fit.fit();
 const status=document.getElementById('connection'), users=document.getElementById('users'); let ws, retry=1000, ready=false;
 function connect(){
  const proto=location.protocol==='https:'?'wss:':'ws:'; ws=new WebSocket(proto+'//'+location.host);
  ws.onopen=()=>{ready=true;retry=1000;status.textContent='LIVE';status.style.color='#54e3a0';fit.fit();ws.send(JSON.stringify({type:'resize',cols:term.cols,rows:term.rows}));};
  ws.onmessage=e=>{let m;try{m=JSON.parse(e.data)}catch{return}if(m.type==='output')term.write(m.data);if(m.type==='users'||m.type==='status')users.textContent=m.users;if(m.type==='notice')term.writeln('\r\n\x1b[33m[notice] '+m.message+'\x1b[0m\r\n');};
  ws.onclose=()=>{ready=false;status.textContent='RECONNECTING';status.style.color='#e5bd61';setTimeout(connect,retry);retry=Math.min(retry*2,10000);};ws.onerror=()=>ws.close();
 }
 connect();
 fetch('/api/me',{credentials:'same-origin'}).then(r=>r.json()).then(data=>{
  const link=document.getElementById('auth-link'), account=document.getElementById('account');
  if(data.authenticated){
   link.textContent='SIGN OUT'; link.href='#';
   link.onclick=async e=>{e.preventDefault();await fetch('/auth/logout',{method:'POST',credentials:'same-origin'});location.reload();};
   account.textContent=data.user.email || data.user.displayName || 'Google account';
  }
 }).catch(()=>{});
 if(new URLSearchParams(location.search).get('login')==='failed')term.writeln('\r\n\x1b[31mGoogle sign-in failed. Check OAuth settings and try again.\x1b[0m');
 term.onData(data=>{if(ready&&ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'input',data}));});
 window.addEventListener('resize',()=>{fit.fit();if(ready)ws.send(JSON.stringify({type:'resize',cols:term.cols,rows:term.rows}));});
 document.getElementById('clear').onclick=()=>term.clear();term.writeln('\x1b[32mConnecting to shared Alpine Linux...\x1b[0m');
})();