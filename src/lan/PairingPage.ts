// Served only by a Host configured with a browser-trusted certificate.
export const pairingPage = `<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>连接电脑 · AgentBot Workspace</title>
<style>
:root{color-scheme:light dark;font:16px system-ui;color:light-dark(#202733,#e1e5ec);background:light-dark(#f4f6f9,#191c20)}
body{display:grid;place-items:center;margin:0;min-height:100dvh}
main{margin:16px;max-width:380px;padding:32px;border:1px solid #8592a33d;border-radius:20px;background:light-dark(white,#22262c);box-shadow:0 10px 42px #1018270c}
small{color:light-dark(#1765c7,#8dc1ff);font-weight:600}h1{font-size:24px;margin:12px 0}p{font-size:14px;line-height:1.65;opacity:.8}
input,button{width:100%;padding:12px;border-radius:10px;border:1px solid #879ab066;box-sizing:border-box;font:inherit}
button{margin-top:12px;background:#1666c7;color:white;border:0;cursor:pointer}button:disabled{opacity:.6}output{display:block;margin-top:12px;overflow-wrap:anywhere}
</style>
<main><small>AgentBot Workspace</small><h1>连接局域网电脑</h1>
<p>输入电脑上的一次性配对码，然后在电脑上核对并批准申请。配对后，此浏览器可以访问该电脑的任务、文件和终端。</p>
<form><input aria-label="配对码" placeholder="一次性配对码" required autocomplete="off" maxlength="16"><button>申请配对</button></form><output role="status"></output></main>
<script>
const form=document.querySelector('form'), input=document.querySelector('input'), result=document.querySelector('output');
input.value=location.hash.slice(1);history.replaceState(null,'','/pair');
async function post(path,body){
 const response=await fetch('/lan/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 if(!response.ok)throw Error('配对失败，请检查配对码或重新获取。');
 return response.json();
}
form.onsubmit=async event=>{
 event.preventDefault();form.querySelector('button').disabled=true;
 try{
 const p=await post('pair',{secret:input.value.trim(),name:'Workspace 浏览器'});
 input.value='';result.textContent='请在电脑上批准申请 '+p.id;
 while(Date.now()<p.expires){
 await new Promise(r=>setTimeout(r,1800));
 const data=await post('claim',{id:p.id,claim:p.claim});
 if(!data.pending){location.replace('/workspace');return;}
 }
 result.textContent='邀请已过期';
 }catch(e){result.textContent=e.message;}
 finally{form.querySelector('button').disabled=false;}
};
</script></html>`;
