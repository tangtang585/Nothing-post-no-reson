(() => {
 const term = new Terminal({cursorBlink:true,convertEol:true,fontFamily:'ui-monospace,monospace',fontSize:13,scrollback:3000,theme:{background:'#080d12',foreground:'#dce7e3',cursor:'#54e3a0'}});
 const fit = new FitAddon.FitAddon(); term.loadAddon(fit); term.open(document.getElementById('terminal')); fit.fit();
 const status=document.getElementById('connection'), users=document.getElementById('users'); let ws, retry=1000, ready=false, connecting=false;
 async function connect(){
  if(connecting)return; connecting=true;
  try{
   const ticketResponse=await fetch('/api/ws-ticket',{credentials:'same-origin',cache:'no-store'});
   if(!ticketResponse.ok)throw new Error('Could not create terminal session');
   const {ticket}=await ticketResponse.json();
   const proto=location.protocol==='https:'?'wss:':'ws:';
   ws=new WebSocket(proto+'//'+location.host+'/?ticket='+encodeURIComponent(ticket));
   ws.onopen=()=>{connecting=false;ready=true;retry=1000;status.textContent='LIVE';status.style.color='#54e3a0';fit.fit();};
   ws.onmessage=e=>{let m;try{m=JSON.parse(e.data)}catch{return}if(m.type==='output')term.write(m.data);if(m.type==='users'||m.type==='status')users.textContent=m.users;if(m.type==='notice')term.writeln('\r\n\x1b[33m[notice] '+m.message+'\x1b[0m\r\n');};
   ws.onclose=()=>{connecting=false;ready=false;status.textContent='RECONNECTING';status.style.color='#e5bd61';setTimeout(connect,retry);retry=Math.min(retry*2,10000);};
   ws.onerror=()=>ws.close();
  }catch(e){connecting=false;ready=false;status.textContent='RECONNECTING';status.style.color='#e5bd61';setTimeout(connect,retry);retry=Math.min(retry*2,10000);}
 }
 connect();
 fetch('/api/me',{credentials:'same-origin'}).then(r=>r.json()).then(data=>{
  const link=document.getElementById('auth-link'), account=document.getElementById('account');
  if(data.authenticated){
   link.textContent='SIGN OUT'; link.href='#';
   link.onclick=async e=>{e.preventDefault();await fetch('/auth/logout',{method:'POST',credentials:'same-origin'});location.reload();};
   account.textContent=data.user.email || data.user.displayName || 'Google account';
  }else{account.textContent='Guest shared workspace';}
 }).catch(()=>{});
 if(new URLSearchParams(location.search).get('login')==='failed')term.writeln('\r\n\x1b[31mGoogle sign-in failed. Check OAuth settings and try again.\x1b[0m');
 term.onData(data=>{if(ready&&ws&&ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'input',data}));});
 window.addEventListener('resize',()=>fit.fit());
 document.getElementById('clear').onclick=()=>term.clear();
 term.writeln('\x1b[32mConnecting to your Alpine Linux workspace...\x1b[0m');
})();