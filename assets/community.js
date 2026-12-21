/* 乐哲社区 v2：内容聚合广场 — 教程/问答/讨论/资讯 + 签到成长体系，自包含直连 Supabase */
(function(){
'use strict';
var BASE='https://lezhesoft-d0g80z4vb0ac03c39-1300972301.ap-shanghai.app.tcloudbase.com/supabase-proxy';
var KEY='sb_publishable__KOJGRcvoRGC3QiHNg7_qA_-9yGsnCW';
var sb=null, me=null, curFeed='all', curCat='', keyword='', curSort='new', cache={}, pageSize=10, shown=10, pendingPost=null, curDiscussId=null;

function $(s,r){return (r||document).querySelector(s);}
function $$(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s));}
function esc(s){if(s==null)return '';var d=document.createElement('div');d.textContent=String(s);return d.innerHTML;}
function escAttr(s){return esc(s).replace(/"/g,'&quot;');}
/* 净化：优先 DOMPurify，缺失时用内置白名单清理（绝不能退化成转义，否则正文会显示成标签） */
function clean(html){
  if(!html)return '';
  if(typeof DOMPurify!=='undefined'&&DOMPurify.sanitize){
    try{return DOMPurify.sanitize(html,{FORBID_TAGS:['script','style','object','embed','form','input','button','iframe'],ADD_ATTR:['target']});}catch(e){}
  }
  var d=document.createElement('div');
  d.innerHTML=String(html);
  $$('script,style,object,embed,form,input,button,iframe,link,meta,svg',d).forEach(function(n){n.parentNode&&n.parentNode.removeChild(n);});
  $$('*',d).forEach(function(el){
    Array.prototype.slice.call(el.attributes).forEach(function(a){
      var n=a.name.toLowerCase(),v=a.value||'';
      if(n.indexOf('on')===0||n==='srcdoc'||n==='formaction'){el.removeAttribute(a.name);return;}
      if((n==='href'||n==='src'||n==='xlink:href')&&/^\s*(javascript|data:text\/html)/i.test(v))el.removeAttribute(a.name);
    });
  });
  return d.innerHTML;
}
function textOf(html){var d=document.createElement('div');d.innerHTML=clean(html);return (d.textContent||d.innerText||'').trim();}
function ago(d){if(!d)return '刚刚';var diff=Math.max(0,Date.now()-new Date(d).getTime()),m=Math.floor(diff/6e4);if(m<1)return '刚刚';if(m<60)return m+'分钟前';var h=Math.floor(m/60);if(h<24)return h+'小时前';var day=Math.floor(h/24);if(day<7)return day+'天前';return new Date(d).toLocaleDateString('zh-CN');}
var tt;
function toast(msg,type){var t=$('#cmToast');t.textContent=msg;t.className='cm-toast show'+(type?' '+type:'');clearTimeout(tt);tt=setTimeout(function(){t.className='cm-toast';},2600);}

/* 代理对 .single() 支持不一致（有时返回数组），统一安全取首行 */
function pickOne(res){var d=res&&res.data;if(Array.isArray(d))return d[0]||null;return d||null;}
function rows(res){var d=res&&res.data;return Array.isArray(d)?d:[];}
/* 讨论帖 id 是 bigint，问答/公告是 uuid；混查会让 PostgREST 报 400，先按格式分流 */
function isUuid(v){return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v||''));}
function isBigint(v){return /^\d+$/.test(String(v||''));}

/* ---------- 传输治愈：代理偶发把多字节汉字截断成 U+FFFD（显示成方块） ----------
   检测到替换符时才追加并发请求，按 id 逐字段挑「乱码更少」的版本；正常情况零额外开销。 */
function ffdN(v){
  if(typeof v!=='string')return 0;
  var n=0,i=-1;
  while((i=v.indexOf('\uFFFD',i+1))!==-1)n++;
  return n;
}
function deepFfd(v){
  if(typeof v==='string')return ffdN(v);
  if(Array.isArray(v)){for(var i=0;i<v.length;i++){if(deepFfd(v[i])>0)return 1;}return 0;}
  if(v&&typeof v==='object'){for(var k in v){if(deepFfd(v[k])>0)return 1;}}
  return 0;
}
function ffdCount(v){
  if(typeof v==='string')return ffdN(v);
  if(Array.isArray(v)){var n=0;for(var i=0;i<v.length;i++)n+=ffdCount(v[i]);return n;}
  if(v&&typeof v==='object'){var m=0;for(var k in v)m+=ffdCount(v[k]);return m;}
  return 0;
}
/* 把连续 U+FFFD 折成"一个空洞"：代理把一个汉字换成了 2–3 个替换符，
   折成单洞后各副本的"逻辑长度"一致，就能按位置互相补字。 */
function tokenize(s){
  var out=[],i=0,n=s.length;
  while(i<n){
    if(s.charAt(i)==='\uFFFD'){
      var j=i;
      while(j<n&&s.charAt(j)==='\uFFFD')j++;
      out.push(null);i=j;
    }else{out.push(s.charAt(i));i++;}
  }
  return out;
}
function joinTokens(t){
  var r='';
  for(var i=0;i<t.length;i++)r+=(t[i]===null?'\uFFFD':t[i]);
  return r;
}
function firstHole(t){for(var i=0;i<t.length;i++){if(t[i]===null)return i;}return -1;}
function alignedTokens(bt,ct,hi){
  var w=6,a=[],b=[];
  for(var i=Math.max(0,hi-w);i<hi;i++){if(bt[i]!==null)a.push(bt[i]);if(ct[i]!==null)b.push(ct[i]);}
  return a.join('')===b.join('');
}
/* 多个版本的同一段文字 → 取最干净的一份；都脏就按"洞位"互相补字 */
function repairString(vals){
  var best='',bestN=1e9;
  for(var i=0;i<vals.length;i++){
    var n=ffdN(vals[i]);
    if(n===0)return vals[i];
    if(n<bestN){bestN=n;best=vals[i];}
  }
  if(!best)return '';
  for(var guard=0;guard<24;guard++){
    if(best.indexOf('\uFFFD')<0)break;
    var bt=tokenize(best),hi=firstHole(bt);
    if(hi<0)break;
    var filled=false;
    for(var j=0;j<vals.length;j++){
      var ct=tokenize(vals[j]);
      if(hi>=ct.length||ct[hi]===null||!alignedTokens(bt,ct,hi))continue;
      bt[hi]=ct[hi];best=joinTokens(bt);filled=true;break;
    }
    if(!filled)break;
  }
  return best;
}
function mergeRows(sets){
  var map={},order=[],fields={};
  sets.forEach(function(arr){
    arr.forEach(function(row){
      var key=row&&row.id!==undefined?String(row.id):JSON.stringify(row);
      if(!(key in map)){map[key]={};fields[key]={};order.push(key);}
      for(var k in row){
        if(typeof row[k]==='string'){
          if(!fields[key][k])fields[key][k]=[];
          fields[key][k].push(row[k]);
        }else if(!(k in map[key])){map[key][k]=row[k];}
      }
    });
  });
  order.forEach(function(key){
    for(var k in fields[key])map[key][k]=repairString(fields[key][k]);
  });
  return order.map(function(k){return map[k];});
}
function retryMerge(mk,copies){
  var ps=[];
  for(var i=0;i<copies;i++)ps.push(Promise.resolve(mk()).catch(function(){return null;}));
  return Promise.all(ps).then(function(list){
    var sets=[];
    list.forEach(function(r){if(r&&Array.isArray(r.data))sets.push(r.data);});
    if(!sets.length)return null;
    return {data:mergeRows(sets),error:null};
  });
}
function healQuery(mk,copies){
  copies=copies||4;
  return Promise.resolve(mk()).then(function(first){
    if(!first||first.error||!deepFfd(first.data))return first;
    var best=first,round=0;
    function again(){
      round++;
      var ps=[];
      for(var i=0;i<copies;i++)ps.push(Promise.resolve(mk()).catch(function(){return null;}));
      return Promise.all(ps).then(function(rest){
        var sets=[best.data];
        rest.forEach(function(r){if(r&&Array.isArray(r.data))sets.push(r.data);});
        best={data:mergeRows(sets),error:null};
        if(deepFfd(best.data)&&round<2)return again(); // 仍带乱码：再来一轮，最多两轮
        return best;
      });
    }
    return again();
  });
}

/* ---------- 弹窗统一开合：锁滚动 + ESC 关闭 ---------- */
function openModal(sel){var m=$(sel);if(!m)return;m.classList.add('open');document.body.classList.add('cm-lock');}
function closeModal(sel){var m=$(sel);if(!m)return;m.classList.remove('open');if(!$$('.cm-modal.open').length)document.body.classList.remove('cm-lock');}
function closeTopModal(){
  var open=$$('.cm-modal.open');
  if(!open.length)return false;
  var top=open[open.length-1];
  top.classList.remove('open');
  if(top.id==='cmDiscussModal')curDiscussId=null;
  if(!$$('.cm-modal.open').length)document.body.classList.remove('cm-lock');
  return true;
}

/* ---------- URL 同步：?feed= / ?post= ---------- */
function setUrlParam(k,v){
  try{
    var u=new URL(location.href);
    if(v===null||v===undefined||v==='')u.searchParams.delete(k);else u.searchParams.set(k,v);
    history.replaceState({cm:1},'',u.pathname+u.search+u.hash);
  }catch(e){}
}

/* ---------- 点赞去重（本地记录，避免同一人无限刷票） ---------- */
function votedList(){try{var a=JSON.parse(localStorage.getItem('cm_voted')||'[]');return Array.isArray(a)?a:[];}catch(e){return [];}}
function isVoted(k){return votedList().indexOf(k)>=0;}
function markVoted(k){
  var a=votedList();
  if(a.indexOf(k)<0)a.push(k);
  try{localStorage.setItem('cm_voted',JSON.stringify(a.slice(-400)));}catch(e){}
}
function unmarkVoted(k){
  var a=votedList().filter(function(x){return x!==k;});
  try{localStorage.setItem('cm_voted',JSON.stringify(a));}catch(e){}
}

/* ---------- 赞同：讨论 / 回复共用一套（本地立即反馈，服务端校正） ---------- */
var likeCache={};
function likeKey(id){return 'd:'+String(id);}
function isLiked(id){var k=likeKey(id);return !!likeCache[k]||isVoted(k);}
function setLiked(id,on){
  var k=likeKey(id);
  if(on){likeCache[k]=1;markVoted(k);}else{delete likeCache[k];unmarkVoted(k);}
}
function likesOf(id){
  var n=0;
  (DS.discussions||[]).concat(DS.replies||[]).forEach(function(d){
    if(String(d.id)===String(id))n=parseInt(d.likes,10)||0;
  });
  return n;
}
function setLikes(id,v){
  var n=Math.max(0,parseInt(v,10)||0);
  (DS.discussions||[]).concat(DS.replies||[]).forEach(function(d){
    if(String(d.id)===String(id))d.likes=n;
  });
  return n;
}
/* 服务端没打通时，本机记住这次的加减量，刷新后数字不失真 */
function deltaMap(){
  try{var o=JSON.parse(localStorage.getItem('cm_likedelta')||'{}');return o&&typeof o==='object'?o:{};}catch(e){return {};}
}
function deltaOf(id){return parseInt(deltaMap()[likeKey(id)],10)||0;}
function bumpDelta(id,d){
  var m=deltaMap(),k=likeKey(id),v=(parseInt(m[k],10)||0)+d;
  if(v)m[k]=v;else delete m[k];
  try{localStorage.setItem('cm_likedelta',JSON.stringify(m));}catch(e){}
}
function clearDelta(id){
  var m=deltaMap(),k=likeKey(id);
  if(m[k]===undefined)return;
  delete m[k];
  try{localStorage.setItem('cm_likedelta',JSON.stringify(m));}catch(e){}
}
function displayCount(id){return Math.max(0,likesOf(id)+deltaOf(id));}
function isMissingRpc(err){
  if(!err)return false;
  var m=String(err.message||'')+' '+String(err.code||'')+' '+String(err.details||'');
  return err.code==='PGRST202'||err.code==='404'||/could not find the function|does not exist|schema cache/i.test(m);
}
/* 问答点赞 / 浏览：优先走 RPC（票数由服务端统计，前端改不了），SQL 尚未重跑时退回旧写法 */
function voteQuestion(id,onDone){
  sb.rpc('vote_question',{p_id:id}).then(function(r){
    if(r&&r.error){
      if(!isMissingRpc(r.error)){toast('点赞失败：'+friendly(r.error),'error');return;}
      sb.from('questions').select('votes').eq('id',id).then(function(rr){
        var row=pickOne(rr);if(rr.error||!row){toast('点赞失败','error');return;}
        var v=(parseInt(row.votes,10)||0)+1;
        sb.from('questions').update({votes:v}).eq('id',id).then(function(r2){
          if(r2.error){toast('点赞失败：'+friendly(r2.error),'error');return;}
          onDone(v);
        });
      });
      return;
    }
    var d=r&&r.data;
    onDone(d&&d.votes!=null?d.votes:null);
  }).catch(function(){toast('网络异常，请重试','error');});
}
function voteAnswer(id,onDone){
  sb.rpc('vote_answer',{p_id:id}).then(function(r){
    if(r&&r.error){
      if(!isMissingRpc(r.error)){toast('点赞失败：'+friendly(r.error),'error');return;}
      sb.from('answers').select('votes').eq('id',id).then(function(rr){
        var row=pickOne(rr);if(rr.error||!row){toast('点赞失败','error');return;}
        var v=(parseInt(row.votes,10)||0)+1;
        sb.from('answers').update({votes:v}).eq('id',id).then(function(r2){
          if(r2.error){toast('点赞失败：'+friendly(r2.error),'error');return;}
          onDone(v);
        });
      });
      return;
    }
    var d=r&&r.data;
    onDone(d&&d.votes!=null?d.votes:null);
  }).catch(function(){toast('网络异常，请重试','error');});
}
function bumpQuestionView(id,cur){
  sb.rpc('bump_question_view',{p_id:id}).then(function(r){
    if(r&&r.error&&isMissingRpc(r.error)&&cur!=null){
      sb.from('questions').update({views:(parseInt(cur,10)||0)+1}).eq('id',id).then(function(){});
    }
  }).catch(function(){});
}
function applyAnswerCount(qid,n){
  var c=$('#ansCount');if(c)c.textContent=n;
  (DS.questions||[]).forEach(function(q){if(String(q.id)===String(qid))q.answers_count=n;});
  if(cache&&cache.q&&String(cache.q.id)===String(qid))cache.q.answers_count=n;
}
function syncAnswerCount(qid,shown){
  /* 新库由触发器自动维护回答数；若 SQL 还没重跑（触发器没建），退回前端补一次 */
  sb.from('questions').select('answers_count').eq('id',qid).then(function(r2){
    var row=pickOne(r2);if(r2.error||!row)return;
    var n=parseInt(row.answers_count,10)||0;
    if(shown!=null&&n<shown){
      sb.from('questions').update({answers_count:shown}).eq('id',qid).then(function(r3){
        applyAnswerCount(qid,r3&&r3.error?n:shown);
      });
    }else applyAnswerCount(qid,n);
  }).catch(function(){});
}
function paintPostVote(){
  var b=$('#cmVotePost'),n=$('#cmActLike'),t=$('#cmActLikeText');
  if(!b||curDiscussId==null)return;
  var on=isLiked(curDiscussId);
  if(n)n.textContent=displayCount(curDiscussId);
  if(t)t.textContent=on?'已赞同':'赞同';
  b.classList.toggle('voted',on);
  b.setAttribute('aria-pressed',on?'true':'false');
  b.title=on?'取消赞同':'赞同';
}
function paintReplyLike(btn,id){
  if(!btn)return;
  var on=isLiked(id),s=btn.querySelector('span'),c=displayCount(id);
  if(s)s.textContent=c>0?c:'';
  btn.classList.toggle('voted',on);
  btn.setAttribute('aria-pressed',on?'true':'false');
  btn.title=on?'取消赞同':'赞同';
}
function syncMyLikes(){
  if(!sb||!me)return Promise.resolve();
  return sb.from('discussion_likes').select('discussion_id').eq('user_id',me.id).then(function(r){
    if(r&&r.error)return;
    (r.data||[]).forEach(function(row){
      if(row&&row.discussion_id!=null){likeCache[likeKey(row.discussion_id)]=1;markVoted(likeKey(row.discussion_id));}
    });
  }).catch(function(){});
}
function toggleLike(id,btn){
  if(id==null)return;
  if(!me){toast('登录后才能赞同','warning');openLogin();return;}
  if(!sb){toast('服务还没加载好，请稍后再试','warning');return;}
  if(btn&&btn.dataset.busy==='1')return;
  var on=!isLiked(id),isReply=!!(btn&&btn.classList.contains('cm-reply-like'));
  var paint=function(){if(isReply)paintReplyLike(btn,id);else paintPostVote();};
  setLiked(id,on);bumpDelta(id,on?1:-1);paint();
  if(btn){
    btn.classList.add('pop');btn.dataset.busy='1';
    setTimeout(function(){btn.classList.remove('pop');btn.dataset.busy='';},380);
  }
  sb.rpc('toggle_discussion_like',{p_id:Number(id)}).then(function(r){
    if(r&&r.error){
      if(isMissingRpc(r.error))return;      /* 同步功能未开启：保留本机记录 */
      setLiked(id,!on);bumpDelta(id,on?-1:1);paint();
      toast('赞同没成功，请稍后再试','warning');
      return;
    }
    var n=(r&&typeof r.data==='number')?r.data:null;
    clearDelta(id);
    setLikes(id,n==null?likesOf(id)+(on?1:-1):n);
    paint();
    if(on)toast('已赞同');
  }).catch(function(){
    setLiked(id,!on);bumpDelta(id,on?-1:1);paint();
    toast('网络异常，赞同失败','warning');
  });
}

/* ---------- 内容治理：发帖前自检 + 禁言/封号状态 ---------- */
var myPen=null;                       /* {status:'mute'|'ban', reason, until, forever} */
var MOD_KIND={dirty:'不文明用语',ads:'引流广告',custom:'违规内容'};
function modBlockMsg(res){
  var hits=(res&&res.hits)||[],first=hits[0];
  if(!first)return '内容不符合社区规范，请修改后再发';
  return '内容里有'+(MOD_KIND[first.kind]||'违规词')+'「'+first.term+'」，改掉之后再发';
}
/* 发帖前问一次服务端：ok / warn（放行但提示）/ block（拦）/ mute|ban（被限制） */
function checkContent(html,where){
  if(!sb)return Promise.resolve({status:'ok'});
  var txt=textOf(html);
  if(!txt)return Promise.resolve({status:'ok'});
  return sb.rpc('moderation_check',{p_text:txt,p_where:where||'',p_log:true}).then(function(r){
    if(r&&r.error)return {status:'ok'};        /* 表/函数还没建：不挡用户 */
    return (r&&r.data)||{status:'ok'};
  }).catch(function(){return {status:'ok'};});
}
/* 命中提醒词时给一句轻提示，然后照样发 */
function modWarnToast(res){
  var hits=(res&&res.hits)||[];
  if(!hits.length)return;
  toast('提醒：内容里有「'+hits[0].term+'」，请注意社区规范','warning');
}
function paintPenalty(){
  var old=$('#cmPenBanner');
  if(old)old.parentNode.removeChild(old);
  var ed=$('#cmReplyInput'),send=$('#cmReplySend');
  if(!myPen){
    if(ed){ed.setAttribute('contenteditable','true');ed.removeAttribute('data-pen');}
    return;
  }
  var isBan=myPen.status==='ban';
  var when=myPen.forever?'永久':(myPen.until?fmtTime(myPen.until):'');
  var bar=document.createElement('div');
  bar.id='cmPenBanner';
  bar.className='cm-pen-banner'+(isBan?' is-ban':'');
  bar.innerHTML='<b>'+(isBan?'账号已被封禁':'账号已被禁言')+'</b>'
    +'<span>'+(myPen.reason?esc(myPen.reason):'违反社区规范')+(when?' · '+(myPen.forever?'永久':when+' 解除'):'')+'</span>'
    +'<em>'+(isBan?'解封前不能发布任何内容':'期间可以浏览，但不能发帖、评论、回答')+'</em>';
  document.body.appendChild(bar);
  if(ed){ed.setAttribute('contenteditable','false');ed.setAttribute('data-pen',myPen.status);}
  if(send)send.disabled=true;
}
function applyPenalty(pen){
  myPen=(pen&&pen.status&&pen.status!=='ok')?pen:null;
  paintPenalty();
  if(myPen&&typeof syncSendState==='function')syncSendState();
}
function loadPenalty(){
  if(!sb||!me){applyPenalty(null);return Promise.resolve();}
  return sb.rpc('my_punishment').then(function(r){
    if(r&&r.error)return;                   /* 函数还没建：静默 */
    applyPenalty(r.data||{status:'ok'});
  }).catch(function(){});
}

/* ---------- 用户举报 ---------- */
var reportCtx=null,reportReason='';
function reportedList(){try{var a=JSON.parse(localStorage.getItem('cm_reported')||'[]');return Array.isArray(a)?a:[];}catch(e){return [];}}
function isReported(type,id){return reportedList().indexOf(String(type)+':'+String(id))>=0;}
function markReported(type,id){
  var k=String(type)+':'+String(id),a=reportedList();
  if(a.indexOf(k)<0)a.push(k);
  try{localStorage.setItem('cm_reported',JSON.stringify(a.slice(-300)));}catch(e){}
}
function paintReportReason(){
  $$('#cmReportReasons .cm-report-reason').forEach(function(b){
    var on=b.dataset.reason===reportReason;
    b.classList.toggle('on',on);b.setAttribute('aria-checked',on?'true':'false');
  });
  var sub=$('#cmReportSubmit');if(sub)sub.disabled=!reportReason;
}
function openReport(type,id,author){
  if(!requireLogin())return;
  if(author&&me&&String(author)===String(me.id)){toast('不能举报自己的内容','warning');return;}
  if(isReported(type,id)){toast('你已经举报过这条内容了，站长会尽快处理','warning');return;}
  reportCtx={type:type,id:String(id)};
  reportReason='';
  var d=$('#cmReportDetail');if(d)d.value='';
  var c=$('#cmReportCount');if(c)c.textContent='0';
  paintReportReason();
  openModal('#cmReportModal');
}
function closeReport(){closeModal('#cmReportModal');reportCtx=null;}
function refreshReportedUI(type,id){
  if(curDiscussId!=null){
    var p=(DS.discussions||[]).filter(function(d){return String(d.id)===String(curDiscussId);})[0];
    if(p)fillDiscuss(p);
    renderReplies(String(curDiscussId));
  }
  if(typeof cache!=='undefined'&&cache.qid!=null&&$('#cmDetail')&&!$('#cmDetail').classList.contains('hidden')){
    if(type==='question'&&cache.q)renderDetail(cache.q,cache.qid,true);
    else loadAnswers(cache.qid);
  }
}
function submitReport(){
  if(!reportCtx||!reportReason)return;
  var btn=$('#cmReportSubmit');if(!btn||btn.disabled)return;
  var ctx={type:reportCtx.type,id:reportCtx.id},reason=reportReason;
  var detail=($('#cmReportDetail')&&$('#cmReportDetail').value||'').trim();
  var old=btn.textContent;btn.disabled=true;btn.textContent='提交中…';
  var done=function(){btn.disabled=false;btn.textContent=old;};
  sb.rpc('submit_report',{p_type:ctx.type,p_target:ctx.id,p_reason:reason,p_detail:detail||null}).then(function(r){
    done();
    if(r&&r.error){
      var err=r.error,m=String(err.message||'');
      if(isMissingRpc(err)||/could not find the function/i.test(m)){
        toast('举报功能还没开启（管理员尚未执行建表 SQL），请稍后再试','warning');return;
      }
      if(/not authenticated|请先登录/i.test(m)){closeReport();openLogin();return;}
      if(/已经举报|duplicate/i.test(m)){markReported(ctx.type,ctx.id);closeReport();toast('你已经举报过这条内容了，站长会尽快处理','warning');return;}
      toast('举报失败：'+friendly(err),'error');return;
    }
    var st=(r&&r.data&&r.data.status)||'ok';
    markReported(ctx.type,ctx.id);
    closeReport();
    if(st==='duplicate'){toast('你已经举报过这条内容了，站长会尽快处理','warning');return;}
    toast('举报已提交，感谢你维护社区环境','success');
    refreshReportedUI(ctx.type,ctx.id);
  }).catch(function(e){done();toast('举报失败：'+friendly(e),'error');});
}

/* ---------- Supabase ---------- */
function initSb(){
  var tries=0;
  (function loop(){
    if(window.supabase&&window.supabase.createClient){
      try{sb=window.supabase.createClient(BASE,KEY,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});}catch(e){console.error(e);}
      onReady();return;
    }
    if(++tries>60){toast('服务加载失败，请刷新重试','error');return;}
    setTimeout(loop,200);
  })();
}
function onReady(){
  if(!sb){toast('服务不可用','error');return;}
  sb.auth.getSession().then(function(r){
    me=(r.data&&r.data.session&&r.data.session.user)||null;
    renderUser();
    loadPoints();
    syncMyLikes().then(function(){return loadPenalty();}).then(function(){loadAll();},function(){loadAll();});
  });
  sb.auth.onAuthStateChange(function(_e,sess){
    var had=!!me;
    me=(sess&&sess.user)||null;renderUser();renderCheckin();
    if(me)loadPoints();else{EXP={uid:null,points:0,streak:0,last_checkin:null};renderCheckin();}
    if(!me)applyPenalty(null);
    if(me&&!had){
      syncMyLikes().then(function(){return loadPenalty();}).then(function(){
        if(curDiscussId==null)return;
        var p=(DS.discussions||[]).filter(function(d){return String(d.id)===String(curDiscussId);})[0];
        if(p){fillDiscuss(p);renderReplies(String(curDiscussId));}
      });
    }
  });
}
function renderUser(){
  var box=$('#cmUser');
  if(me){
    var label=userName(me.id);
    box.innerHTML='<span class="cm-avatar" id="cmUserAva">'+avInner(me.id)+'</span><span class="cm-uname">'+esc(label)+'</span><button class="btn btn-sm" id="cmLogout">退出</button>';
    $('#cmLogout').onclick=function(){sb.auth.signOut().then(function(){toast('已退出');loadAll();});};
    loadProfiles([me.id]).then(function(){
      if(!me)return;
      var a=$('#cmUserAva');if(a)a.innerHTML=avInner(me.id);
      var u=$('.cm-uname',box);if(u)u.textContent=userName(me.id);
      var who=$('#cmAnsWho');if(who)who.textContent='当前身份：'+userName(me.id);
      updateReplyComposer();
    });
  }else{
    box.innerHTML='<button class="btn btn-sm btn-primary" id="cmLogin">登录 / 注册</button>';
    $('#cmLogin').onclick=openLogin;
  }
  updateReplyComposer();
  var who=$('#cmAnsWho');
  if(who)who.textContent=me?('当前身份：'+userName(me.id)):'登录后即可回答';
}
function requireLogin(){if(me)return true;toast('请先登录','warning');openLogin();return false;}

/* ---------- 数据聚合（先渲染首屏，再在后台修复偶发乱码） ---------- */
var DS={tutorials:[],questions:[],discussions:[],replies:[],software:[],announcements:[]};
var postOpened=false;
/* software_discussions 一张表同时存主帖(parent_id 为空)和跟帖(parent_id 指向被回复的楼层)，
   信息流只显示主帖，跟帖按 parent_id 挂到对应讨论里 */
function splitDiscRows(all){
  var tops=[],reps=[];
  (all||[]).forEach(function(x){
    if(x.parent_id===null||x.parent_id===undefined||x.parent_id==='')tops.push(x);
    else reps.push(x);
  });
  return {tops:tops,reps:reps};
}
function applyData(rs,silent){
  DS.tutorials=rows(rs[0]);DS.questions=rows(rs[1]);
  var sp=splitDiscRows(rows(rs[2]));
  DS.discussions=sp.tops;DS.replies=sp.reps;
  DS.software=rows(rs[3]);DS.announcements=rows(rs[4]);
  updateStats();renderAnnouncements();renderRank();
  var detailOpen=$('#cmDetail')&&!$('#cmDetail').classList.contains('hidden');
  if(!silent){renderFeed();}
  else if(!detailOpen){renderFeed(true);}
  /* 补字重渲染后，若讨论弹窗还开着，把正文和跟帖都换成治愈后的版本 */
  if(silent&&curDiscussId!=null){
    var cur=(DS.discussions||[]).filter(function(d){return String(d.id)===curDiscussId;})[0];
    if(cur){fillDiscuss(cur);renderReplies(curDiscussId);}
  }
  if(!postOpened&&pendingPost&&!detailOpen){postOpened=true;var pid=pendingPost;pendingPost=null;openPost(pid,true);}
}

/* ?post= 分享链接：先按缓存判断这条 id 是问答还是讨论，再打开对应弹窗 */
function openPost(id,fromUrl){
  var sid=String(id);
  var isQ=(DS.questions||[]).some(function(x){return String(x.id)===sid;});
  if(isQ){openDetail(id,fromUrl);return true;}
  var isD=(DS.discussions||[]).some(function(x){return String(x.id)===sid;});
  if(isD){openDiscuss(id);return true;}
  /* 缓存里没有（比如刚发布还没刷新）：按 id 格式分流再查，避免把 uuid 塞进 bigint 列触发 400 */
  if(sb){
    if(isUuid(sid)){openDetail(id,fromUrl);return true;}   // 问答是 uuid，直接走问答详情
    if(!isBigint(sid)){openDetail(id,fromUrl);return true;} // 非数字也按问答处理，别查 bigint 列
    sb.from('software_discussions').select('*').eq('id',id).then(function(r){
      var row=r&&r.data&&r.data[0];
      if(row&&!r.error){
        if(row.parent_id===null||row.parent_id===undefined||row.parent_id===''){
          DS.discussions=DS.discussions||[];
          DS.discussions.unshift(row);
          renderFeed();
          openDiscuss(id);
        }else{
          /* 分享的是某条回复：先把它塞进缓存，再打开它所在的主帖 */
          DS.replies=DS.replies||[];
          if(!DS.replies.some(function(x){return String(x.id)===String(row.id);}))DS.replies.push(row);
          openDiscuss(row.parent_id);
        }
      }else{
        openDetail(id,fromUrl);
      }
    }).catch(function(){openDetail(id,fromUrl);});
    return true;
  }
  openDetail(id,fromUrl);
  return false;
}
/* 查询变体：代理的乱码位置跟响应字节有关，换个列顺序/列集合能换一个"坏点"，
   多取几份就有机会拿到干净版本（实测同一请求连取 4 次，坏点会移动）。 */
function makeQuery(table,orderFn){
  var keys=null,flip=0;
  var fn=function(){
    var cols='*';
    if(keys&&keys.length){
      var list=(flip++%2)?keys:keys.slice().reverse();
      cols=list.join(',');
    }
    var b=sb.from(table).select(cols);
    return orderFn?orderFn(b):b;
  };
  fn.seed=function(rows){if(rows&&rows[0])keys=Object.keys(rows[0]);};
  return fn;
}
function loadAll(){
  var qs=[
    makeQuery('tutorials',function(b){return b.order('created_at',{ascending:false});}),
    makeQuery('questions',function(b){return b.order('is_pinned',{ascending:false}).order('created_at',{ascending:false});}),
    makeQuery('software_discussions',function(b){return b.order('created_at',{ascending:false});}),
    function(){return sb.from('software').select('id,name,category,description,icon_url,downloads,views,created_at').order('created_at',{ascending:false}).limit(12);},
    makeQuery('announcements',function(b){return b.order('pinned',{ascending:false}).order('created_at',{ascending:false});})
  ];
  Promise.all(qs.map(function(f){return Promise.resolve(f()).catch(function(e){return {error:e,data:[]};});})).then(function(rs){
    applyData(rs);
    // 后台治愈：只对含替换符的表追加请求（换列序取多份，按字段挑干净的），修好后再渲染一次
    rs.forEach(function(r,i){
      if(!r||!deepFfd(r.data))return;
      if(qs[i].seed)qs[i].seed(r.data);
      var round=0;
      (function go(){
        round++;
        retryMerge(qs[i],4).then(function(b){
          if(!b||!b.data)return;
          if(ffdCount(b.data)>=ffdCount(rs[i].data))return;
          rs[i]=b;applyData(rs,true);
          if(deepFfd(b.data)&&round<3)go();
        });
      })();
    });
  });
}
function renderAnnouncements(){
  var box=$('#cmNoticeBody');if(!box)return;
  var a=(DS.announcements||[]).slice().sort(function(x,y){
    var xp=x.pinned?1:0,yp=y.pinned?1:0;
    if(xp!==yp)return yp-xp;
    return new Date(y.created_at||0)-new Date(x.created_at||0);
  });
  if(!a.length)return; // 无公告时保留 HTML 里的默认 3 条
  box.innerHTML=a.slice(0,6).map(function(x){
    return '<p data-notice="'+escAttr(x.id)+'"'+(x.pinned?' class="is-pinned"':'')+'><span class="dot"></span>'+(x.pinned?'<span class="cm-notice-pin">置顶</span>':'')+esc(cleanTitle(x.title)||textOf(x.content||''))+'</p>';
  }).join('');
  $$('#cmNoticeBody p[data-notice]').forEach(function(p){
    p.addEventListener('click',function(){openNotice(p.dataset.notice);});
  });
}
/* 轻量 Markdown：只处理 **粗体**，其余按纯文本转义，保留换行 */
function miniMd(s){
  var h=esc(String(s||''));
  return h.replace(/\*\*([^*\n]+)\*\*/g,'<strong>$1</strong>');
}
function openNotice(id){
  var a=(DS.announcements||[]).filter(function(x){return String(x.id)===String(id);})[0];
  if(!a){toast('公告不存在或已删除','warning');return;}
  $('#cmNoticeTitle').textContent=cleanTitle(a.title)||'社区公告';
  $('#cmNoticeContent').innerHTML=miniMd(a.content||'');
  $('#cmNoticeMeta').textContent=a.created_at?('发布于 '+new Date(a.created_at).toLocaleString('zh-CN')):'';
  openModal('#cmNoticeModal');
}
function closeNotice(){closeModal('#cmNoticeModal');}
/* ---------- 评论富媒体：表情 + 图片（支持直接粘贴截图） ---------- */
var EMOJI_SETS=[
  {k:'常用',e:['😀','😃','😄','😁','😆','😅','🤣','😂','🙂','🙃','😉','😊','😇','🥰','😍','🤩','😘','😋','😜','🤪','🤔','🤨','😐','😴','😌','😮','😲','🙄','😭','😢','😤','😡','🥺','🤯','😱','🤗','✌️','👍','👌','🙏','👏','🎉','🔥','💯','✅','❌','⚠️','💡','✨','🎯']},
  {k:'表情',e:['😺','🐶','🐱','🐭','🐹','🐰','🦊','🐻','🐼','🐨','🐯','🦁','🐮','🐷','🐸','🐵','🙈','🙉','🙊','🐔','🐧','🐦','🦄','🐝','🐞','🦋','🐳','🐟','🌵','🌱','🌸','🌻','🍀','🌈','☀️','🌙','⭐','⚡','❄️','🍎','🍉','🍓','🍕','🍔','🍟','☕','🍺','🎂']},
  {k:'手势',e:['👋','🤚','✋','🖖','👊','✊','🤛','🤜','👎','☝️','👆','👇','👈','👉','🤞','🤟','🤘','🤙','🖐️','👀','💅','🙌','👐','🤲','🤷','🤦','🙋','💁','🙇','🧎','🫡','🫶']},
  {k:'符号',e:['❤️','🧡','💛','💚','💙','💜','🖤','🤍','💔','🔞','⭕','✔️','❗','❓','‼️','⁉️','➕','➖','➡️','⬅️','⬆️','⬇️','🔄','🔗','📌','📎','📝','📄','📂','🔍','🔧','⚙️','🧩','💻','🖥️','⌨️','🖱️','📱','📷','🎨','🖌️','✏️','📊','📈','📉','⏰','🚀']}
];
var emojiPanel=null, emojiTarget=null, savedRange=null, imgTarget=null;

function caretSave(ed){
  if(!ed)return;
  var s=window.getSelection();
  if(!s||!s.rangeCount)return;
  var r=s.getRangeAt(0);
  if(ed.contains(r.commonAncestorContainer))savedRange=r.cloneRange();
}
function caretRestore(ed){
  ed.focus();
  var s=window.getSelection();
  if(!s)return;
  if(savedRange&&ed.contains(savedRange.commonAncestorContainer)){
    try{s.removeAllRanges();s.addRange(savedRange);return;}catch(e){}
  }
  var r=document.createRange();
  r.selectNodeContents(ed);r.collapse(false);
  s.removeAllRanges();s.addRange(r);
}
function insertAtCaret(ed,html){
  if(!ed)return;
  caretRestore(ed);
  try{document.execCommand('insertHTML',false,html);}
  catch(e){ed.insertAdjacentHTML('beforeend',html);}
  caretSave(ed);
  ed.dispatchEvent(new Event('input',{bubbles:true}));
}
function buildEmojiPanel(){
  if(emojiPanel)return emojiPanel;
  var box=document.createElement('div');
  box.className='cm-emoji';box.hidden=true;
  box.innerHTML='<div class="cm-emoji-tabs"></div><div class="cm-emoji-grid"></div>';
  var tabs=box.querySelector('.cm-emoji-tabs'),grid=box.querySelector('.cm-emoji-grid');
  function paint(i){
    Array.prototype.forEach.call(tabs.children,function(t,j){t.classList.toggle('on',j===i);});
    grid.innerHTML=EMOJI_SETS[i].e.map(function(em){return '<button type="button" tabindex="-1">'+em+'</button>';}).join('');
    grid.scrollTop=0;
  }
  EMOJI_SETS.forEach(function(set,i){
    var b=document.createElement('button');
    b.type='button';b.className='cm-emoji-tab'+(i===0?' on':'');b.textContent=set.k;
    b.addEventListener('mousedown',function(e){e.preventDefault();});
    b.onclick=function(){paint(i);};
    tabs.appendChild(b);
  });
  grid.addEventListener('mousedown',function(e){e.preventDefault();});
  grid.addEventListener('click',function(e){
    var b=e.target.closest('button');if(!b||!emojiTarget)return;
    insertAtCaret(emojiTarget,b.textContent);
  });
  paint(0);
  document.body.appendChild(box);
  emojiPanel=box;
  return box;
}
function closeEmoji(){
  if(!emojiPanel||emojiPanel.hidden)return;
  emojiPanel.hidden=true;
  var eb=$('#cmReplyEmoji');if(eb)eb.setAttribute('aria-expanded','false');
  $$('.cm-editor-tools button[data-media="emoji"]').forEach(function(b){b.classList.remove('on');});
}
function openEmoji(btn,ed){
  if(!ed)return;
  buildEmojiPanel();
  if(!emojiPanel.hidden&&emojiTarget===ed){closeEmoji();return;}
  emojiTarget=ed;
  caretSave(ed);
  emojiPanel.hidden=false;
  var w=emojiPanel.offsetWidth,h=emojiPanel.offsetHeight,r=btn.getBoundingClientRect();
  var left=Math.min(Math.max(8,r.left),window.innerWidth-w-8);
  var top=r.top-h-10;
  if(top<8)top=r.bottom+10;
  if(top+h>window.innerHeight-8)top=Math.max(8,window.innerHeight-h-8);
  emojiPanel.style.left=Math.round(left)+'px';
  emojiPanel.style.top=Math.round(top)+'px';
  if(btn.id==='cmReplyEmoji')btn.setAttribute('aria-expanded','true');
  else btn.classList.add('on');
}
function compressTo(src,maxW,q,cb){
  var im=new Image();
  im.onload=function(){
    try{
      var w=im.naturalWidth||im.width,h=im.naturalHeight||im.height;
      if(!w||!h){cb(src);return;}
      if(w>maxW){h=Math.round(h*maxW/w);w=maxW;}
      var c=document.createElement('canvas');c.width=w;c.height=h;
      var x=c.getContext('2d');
      x.fillStyle='#fff';x.fillRect(0,0,w,h);
      x.drawImage(im,0,0,w,h);
      var out=c.toDataURL('image/jpeg',q);
      cb(out&&out.length>2000&&out.length<src.length?out:src);
    }catch(e){cb(src);}
  };
  im.onerror=function(){cb(src);};
  im.src=src;
}
function pickFor(ed){
  var pick=$('#cmImgPick');if(!pick)return;
  imgTarget=ed;caretSave(ed);
  pick.value='';
  pick.click();
}
function insertImageFiles(ed,files){
  files=[].slice.call(files||[]).filter(function(f){return f&&/^image\//i.test(f.type);});
  if(!files.length){toast('请选择图片文件','warning');return;}
  if(files.length>4)files=files.slice(0,4);
  caretSave(ed);
  var seq=Promise.resolve();
  files.forEach(function(f){
    seq=seq.then(function(){
      return new Promise(function(res){
        if(f.size>8*1024*1024){toast('单张图片不要超过 8MB','warning');res('');return;}
        var fr=new FileReader();
        fr.onload=function(e){compressTo(e.target.result,1280,0.74,res);};
        fr.onerror=function(){res('');};
        fr.readAsDataURL(f);
      }).then(function(d){
        if(!d)return;
        insertAtCaret(ed,'<img class="cm-inline-img" src="'+d+'" alt="截图">');
      });
    });
  });
  toast('正在处理图片…');
  seq.then(function(){
    if(ed.id==='cmReplyInput')syncSendState();
    toast('图片已插入','success');
  });
}
function mediaPaste(e,ed){
  var cd=e.clipboardData||window.clipboardData;
  if(!cd)return false;
  var files=[],items=cd.items||[],i;
  for(i=0;i<items.length;i++){
    if(items[i].kind==='file'&&/^image\//i.test(items[i].type)){
      var f=items[i].getAsFile();if(f)files.push(f);
    }
  }
  if(!files.length&&cd.files){
    for(i=0;i<cd.files.length;i++)if(/^image\//i.test(cd.files[i].type))files.push(cd.files[i]);
  }
  if(!files.length)return false;
  e.preventDefault();
  caretSave(ed);
  insertImageFiles(ed,files);
  return true;
}
function bindDrop(ed){
  if(!ed||ed.dataset.dropBound==='1')return;
  ed.dataset.dropBound='1';
  ['dragenter','dragover'].forEach(function(t){
    ed.addEventListener(t,function(e){e.preventDefault();ed.classList.add('cm-drop');});
  });
  ['dragleave','drop'].forEach(function(t){
    ed.addEventListener(t,function(e){e.preventDefault();ed.classList.remove('cm-drop');});
  });
  ed.addEventListener('drop',function(e){
    var dt=e.dataTransfer;if(!dt||!dt.files||!dt.files.length)return;
    var files=[].slice.call(dt.files).filter(function(f){return /^image\//i.test(f.type);});
    if(!files.length)return;
    e.preventDefault();caretSave(ed);insertImageFiles(ed,files);
  });
}
function initMediaUI(){
  buildEmojiPanel();
  var pick=$('#cmImgPick');
  if(pick&&pick.dataset.bound!=='1'){
    pick.dataset.bound='1';
    pick.addEventListener('change',function(){
      var files=[].slice.call(pick.files||[]);pick.value='';
      if(imgTarget)insertImageFiles(imgTarget,files);
    });
  }
  document.addEventListener('mousedown',function(e){
    if(!emojiPanel||emojiPanel.hidden)return;
    if(e.target.closest('.cm-emoji'))return;
    if(e.target.closest('#cmReplyEmoji')||e.target.closest('[data-media="emoji"]'))return;
    closeEmoji();
  });
  document.addEventListener('keydown',function(e){
    if(e.key!=='Escape'&&e.keyCode!==27)return;
    var hit=false;
    if(emojiPanel&&!emojiPanel.hidden){closeEmoji();hit=true;}
    var iv=$('#cmImgView');
    if(iv&&!iv.hidden){closeImgView();hit=true;}
    if(hit){e.stopPropagation();e.preventDefault();}
  },true);
  document.addEventListener('click',function(e){
    var img=e.target.closest('.cm-reply-body img, .cm-discuss-body img');
    if(!img||!img.src)return;
    var box=$('#cmImgView');
    if(!box)return;
    box.querySelector('img').src=img.src;
    box.hidden=false;
    document.body.classList.add('cm-lock');
  });
  var view=$('#cmImgView');
  if(view){
    view.addEventListener('click',function(e){if(e.target===view)closeImgView();});
    var x=$('#cmImgViewClose');
    if(x)x.onclick=closeImgView;
  }
}
function closeImgView(){
  var box=$('#cmImgView');
  if(!box||box.hidden)return;
  box.hidden=true;
  box.querySelector('img').removeAttribute('src');
  if(!$$('.cm-modal.open').length)document.body.classList.remove('cm-lock');
}
/* ---------- 讨论详情 + 评论区 ---------- */
var profileMap={}, replyTarget=null, replySort='time', curDiscussAuthor=null;
try{ profileMap=JSON.parse(localStorage.getItem('cm_profiles')||'{}')||{}; }catch(e){ profileMap={}; }
function userName(uid){
  if(!uid)return '匿名用户';
  var p=profileMap[String(uid)];
  if(p){
    if(p.username)return p.username;
    if(p.email)return String(p.email).split('@')[0];
  }
  if(me&&me.id===uid){var e=me.email||me.phone||'';if(e)return e.split('@')[0];}
  return '社区用户';
}
/* 头像：优先 profiles.avatar_url，缺图时统一灰色人形（不用字母数字，避免出现「2」这种怪头像） */
function imgUrl(u){
  u=String(u||'').trim();
  if(!u)return '';
  if(/^(https?:|data:|blob:)/i.test(u))return u;
  if(u.indexOf('//')===0)return 'https:'+u;
  if(u.charAt(0)==='/')return location.origin+u;
  return location.origin+'/'+u;
}
function avInner(uid){
  var p=profileMap[String(uid||'')]||{},url=imgUrl(p.avatar_url);
  return (url?'<img src="'+escAttr(url)+'" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">':'')+
    '<i class="fas fa-user" aria-hidden="true"></i>';
}
function fmtTime(d){
  if(!d)return '';
  var t=new Date(d);if(isNaN(t.getTime()))return '';
  var p=function(n){return (n<10?'0':'')+n;};
  var same=t.getFullYear()===new Date().getFullYear();
  return (same?'':t.getFullYear()+'-')+p(t.getMonth()+1)+'-'+p(t.getDate())+' '+p(t.getHours())+':'+p(t.getMinutes());
}
function favList(){try{var a=JSON.parse(localStorage.getItem('cm_fav')||'[]');return Array.isArray(a)?a:[];}catch(e){return [];}}
function isFav(id){return !!id&&favList().indexOf(String(id))>=0;}
function paintFavBtn(){
  var b=$('#cmActFav');if(!b)return;
  var on=isFav(curDiscussId);
  b.innerHTML='<i class="'+(on?'fas':'far')+' fa-star"></i> '+(on?'已收藏':'收藏');
  b.classList.toggle('on',on);
}
function toggleFav(){
  if(!curDiscussId){toast('讨论还没打开','warning');return;}
  var a=favList(),k=String(curDiscussId),i=a.indexOf(k);
  if(i>=0){a.splice(i,1);toast('已取消收藏');}else{a.push(k);toast('已收藏，可在浏览器里找回');}
  try{localStorage.setItem('cm_fav',JSON.stringify(a));}catch(e){}
  paintFavBtn();
}

function cacheProfiles(){
  try{
    var ks=Object.keys(profileMap).slice(-120),o={};
    ks.forEach(function(k){o[k]=profileMap[k];});
    localStorage.setItem('cm_profiles',JSON.stringify(o));
  }catch(e){}
}
function loadProfiles(ids,retry){
  var need=(ids||[]).filter(function(id){return id&&!profileMap[String(id)];});
  if(!need.length||!sb)return Promise.resolve();
  return sb.from('profiles').select('id,username,email,avatar_url').in('id',need).then(function(r){
    rows(r).forEach(function(p){if(p&&p.id)profileMap[String(p.id)]=p;});
    cacheProfiles();
  }).catch(function(){
    if(!retry){setTimeout(function(){loadProfiles(need,true);},900);}
  });
}
/* 一条主帖下的所有跟帖（含楼中楼），按 parent_id 连成树 */
function descendantsOf(postId){
  var out=[],seen={};
  (function walk(pid){
    (DS.replies||[]).forEach(function(r){
      if(String(r.parent_id)!==String(pid))return;
      if(seen[String(r.id)])return;
      seen[String(r.id)]=1;out.push(r);walk(r.id);
    });
  })(postId);
  return out;
}
function replyCountMap(){
  var map={};
  (DS.replies||[]).forEach(function(r){
    var pid=r.parent_id,guard=0;
    while(pid!=null&&guard++<20){
      if((DS.discussions||[]).some(function(d){return String(d.id)===String(pid);})){
        var k=String(pid);map[k]=(map[k]||0)+1;break;
      }
      var up=(DS.replies||[]).filter(function(x){return String(x.id)===String(pid);})[0];
      if(!up)break;
      pid=up.parent_id;
    }
  });
  return map;
}
function replyItem(r,depth,parent){
  var name=userName(r.user_id);
  var isSub=!!depth;
  return '<div class="cm-reply'+(isSub?' cm-reply-sub':'')+'" data-reply="'+escAttr(r.id)+'">'+
    '<div class="cm-reply-ava">'+avInner(r.user_id)+'</div>'+
    '<div class="cm-reply-main">'+
      '<div class="cm-reply-name">'+esc(name)+
        (curDiscussAuthor&&String(r.user_id)===String(curDiscussAuthor)?'<span class="cm-reply-badge">作者</span>':'')+
        (isSub&&parent?'<span class="cm-reply-tag"> 回复 </span><b>'+esc(userName(parent.user_id))+'</b>':'')+
      '</div>'+
      '<div class="cm-reply-body">'+clean(r.content)+'</div>'+
      '<div class="cm-reply-ops">'+
        '<span class="cm-reply-time">'+fmtTime(r.created_at)+'</span>'+
        '<button type="button" data-rreply="'+escAttr(r.id)+'">回复</button>'+
        '<button type="button" class="cm-reply-like'+(isLiked(r.id)?' voted':'')+'" data-rlike="'+escAttr(r.id)+'" aria-pressed="'+(isLiked(r.id)?'true':'false')+'" title="赞同">'+
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10.5v9"/><path d="M7 19.5h9.1a2.2 2.2 0 0 0 2.15-1.75l1.3-6.1A2.2 2.2 0 0 0 17.4 8.9H13V6.2a2.2 2.2 0 0 0-2.2-2.2l-3.8 6.5"/></svg>'+
          '<span>'+((displayCount(r.id)>0)?displayCount(r.id):'')+'</span>'+
        '</button>'+
        ((me&&r.user_id&&String(r.user_id)===String(me.id))
          ?'<button type="button" class="cm-reply-del" data-rdel="'+escAttr(r.id)+'">删除</button>'
          :(isReported('reply',r.id)
          ?'<button type="button" class="cm-reply-report" disabled>已举报</button>'
          :'<button type="button" class="cm-reply-report" data-rreport="'+escAttr(r.id)+'">举报</button>'))+
      '</div>'+
    '</div></div>';
}
function renderReplies(postId){
  var box=$('#cmReplyList');if(!box)return;
  var all=descendantsOf(postId);
  var cnt=$('#cmReplyCount');if(cnt)cnt.textContent=all.length;
  var sortBtn=$('#cmReplySort');if(sortBtn)sortBtn.hidden=!all.length;
  var rHead=$('#cmReplyHead');if(rHead)rHead.hidden=!all.length;
  if(!all.length){
    box.innerHTML='<div class="cm-reply-empty" data-focus-reply="1">'+
      '<i class="far fa-comment-dots" aria-hidden="true"></i>'+
      '<span>来写下第一条评论</span></div>';
    var eb=$('[data-focus-reply]',box);
    if(eb)eb.onclick=function(){
      var ed=$('#cmReplyInput');
      if(ed)ed.focus();
    };
    return;
  }
  var byParent={};
  all.forEach(function(r){var k=String(r.parent_id);(byParent[k]=byParent[k]||[]).push(r);});
  var timeAsc=function(a,b){return new Date(a.created_at||0)-new Date(b.created_at||0);};
  var tops=(byParent[String(postId)]||[]).slice();
  if(replySort==='hot'){
    tops.sort(function(a,b){
      var d=descendantsOf(b.id).length-descendantsOf(a.id).length;
      if(d)return d;
      var l=(b.likes||0)-(a.likes||0);
      return l||timeAsc(a,b);
    });
  }else{
    tops.sort(timeAsc);
  }
  var html='';
  tops.forEach(function(r){
    html+=replyItem(r,0,null);
    (byParent[String(r.id)]||[]).slice().sort(timeAsc).forEach(function(c){html+=replyItem(c,1,r);});
  });
  box.innerHTML=html;
  $$('[data-rreply]',box).forEach(function(btn){
    btn.addEventListener('click',function(){
      if(!requireLogin())return;
      var rid=btn.getAttribute('data-rreply');
      var r=all.filter(function(x){return String(x.id)===String(rid);})[0];
      if(!r)return;
      replyTarget={id:r.id,name:userName(r.user_id)};
      updateReplyTarget();
      var ed=$('#cmReplyInput');if(ed)ed.focus();
    });
  });
  $$('[data-rlike]',box).forEach(function(btn){
    btn.addEventListener('click',function(e){
      e.preventDefault();e.stopPropagation();
      toggleLike(btn.getAttribute('data-rlike'),btn);
    });
  });
  $$('[data-rreport]',box).forEach(function(btn){
    btn.addEventListener('click',function(e){
      e.preventDefault();e.stopPropagation();
      var rid=btn.getAttribute('data-rreport');
      var r=all.filter(function(x){return String(x.id)===String(rid);})[0];
      openReport('reply',rid,r?r.user_id:null);
    });
  });
  $$('[data-rdel]',box).forEach(function(btn){
    btn.addEventListener('click',function(e){
      e.preventDefault();e.stopPropagation();
      var rid=btn.getAttribute('data-rdel');
      deleteContent('reply',rid,function(){renderReplies(postId);loadAll();});
    });
  });
}
function updateReplyTarget(){
  var bar=$('#cmReplyTarget'),nm=$('#cmReplyTargetName');
  if(!bar)return;
  if(replyTarget){
    bar.hidden=false;
    if(nm)nm.textContent=replyTarget.name;
    var ed=$('#cmReplyInput');
    if(ed)ed.setAttribute('data-ph','回复 @'+replyTarget.name+'…');
  }else{
    bar.hidden=true;
    var ed2=$('#cmReplyInput');
    if(ed2)ed2.setAttribute('data-ph','写下你的评论…');
  }
}
function syncSendState(){
  var ed=$('#cmReplyInput'),btn=$('#cmReplySend');
  if(!ed||!btn||btn.dataset.busy==='1')return;
  if(myPen){btn.disabled=true;return;}
  var v=ed.innerHTML||'';
  btn.disabled=!textOf(v)&&!/<img\b/i.test(v);
}
function updateReplyComposer(){
  var av=$('#cmReplyAvatar'),tip=$('#cmReplyTip');
  if(av){
    av.innerHTML=me?avInner(me.id):'<i class="fas fa-user" aria-hidden="true"></i>';
    av.classList.toggle('guest',!me);
  }
  if(tip)tip.textContent=me?'Ctrl + Enter 发送':'登录后参与评论 · Ctrl + Enter 发送';
}
function fillDiscuss(x){
  var d=splitDisc(x.content||'');
  $('#cmDiscussTitle').textContent=d.title||'社区讨论';
  var body=$('#cmDiscussBody');
  if(body)body.innerHTML=d.html||'<p class="cm-discuss-empty">该帖只有标题，暂无更多正文。</p>';
  var n=descendantsOf(String(x.id)).length;
  var name=userName(x.user_id);
  var meta=$('#cmDiscussMeta');
  if(meta)meta.innerHTML=
    '<span class="cm-d-author"><span class="cm-d-ava">'+avInner(x.user_id)+'</span><b>'+esc(name)+'</b></span>'+
    '<span class="cm-d-time">'+fmtTime(x.created_at)+'</span>';
  var lk=$('#cmActLike');
  if(lk)paintPostVote();
  var cm=$('#cmActCmt');if(cm)cm.textContent=n;
  var cnt=$('#cmReplyCount');if(cnt)cnt.textContent=n;
  /* 举报按钮：自己的帖子不显示，已举报的置灰显示「已举报」 */
  var rp=$('#cmActReport'),rt=$('#cmActReportTxt');
  if(rp){
    var own=!!(me&&x.user_id&&String(x.user_id)===String(me.id));
    var done=isReported('post',x.id);
    rp.style.display=own?'none':'';
    rp.disabled=done;
    if(rt)rt.textContent=done?'已举报':'举报';
    rp.title=done?'你已举报过这条讨论':'举报这条讨论';
  }
}
function discussUrl(){
  if(!curDiscussId)return '';
  return location.origin+'/community.html?post='+encodeURIComponent(curDiscussId);
}
function shareDiscuss(){
  var url=discussUrl();
  if(!url)return;
  copyText(url).then(function(){toast('链接已复制，可以分享了');})
    .catch(function(){toast('复制失败，请手动复制地址栏链接','warning');});
}
function openDiscuss(id){
  var x=(DS.discussions||[]).filter(function(d){return String(d.id)===String(id);})[0];
  if(!x){toast('讨论不存在或已删除','warning');return;}
  curDiscussId=String(id);
  curDiscussAuthor=x.user_id||null;
  replyTarget=null;updateReplyTarget();
  var ed=$('#cmReplyInput');
  if(ed&&ed.dataset.pid!==String(id)){ed.innerHTML='';ed.dataset.pid=String(id);savedRange=null;}
  syncSendState();
  fillDiscuss(x);
  updateReplyComposer();
  paintFavBtn();
  openModal('#cmDiscussModal');
  renderReplies(String(id));
  var ids=[x.user_id,me?me.id:null].concat(descendantsOf(String(id)).map(function(r){return r.user_id;})).filter(Boolean);
  loadProfiles(ids).then(function(){
    if(curDiscussId!==String(id))return;
    renderReplies(String(id));
    fillDiscuss(x);
    updateReplyComposer();
  });
  var sc=$('.cm-discuss-scroll');if(sc)sc.scrollTop=0;
}
function closeDiscuss(){curDiscussId=null;curDiscussAuthor=null;replyTarget=null;closeModal('#cmDiscussModal');}
function sendReply(){
  var post=(DS.discussions||[]).filter(function(d){return String(d.id)===String(curDiscussId);})[0];
  if(!post){toast('帖子已失效，请刷新后重试','warning');return;}
  if(!me){toast('登录后才能回复','warning');openLogin();return;}
  var ed=$('#cmReplyInput');
  if(!ed)return;
  var html=clean(ed.innerHTML);
  if(!textOf(html)&&!/<img\b/i.test(html)){toast('先写点内容再发送吧','warning');ed.focus();return;}
  if(textOf(html).length>3000){toast('回复太长了，精简到 3000 字以内','warning');return;}
  var btn=$('#cmReplySend');
  if(btn&&btn.dataset.busy==='1')return;
  var old=btn?btn.innerHTML:'';
  if(btn){btn.dataset.busy='1';btn.disabled=true;btn.innerHTML='发送中…';}
  var payload={
    user_id:me.id,
    parent_id:replyTarget?replyTarget.id:post.id,
    content:html,
    likes:0,
    software_id:post.software_id||'community'
  };
  var done=function(ok,row,err){
    if(btn){btn.dataset.busy='';btn.disabled=false;btn.innerHTML=old;}
    if(!ok){toast('回复失败：'+friendly(err),'error');return;}
    row=row||{id:'local-'+Date.now(),created_at:new Date().toISOString(),content:html,parent_id:payload.parent_id,likes:0,user_id:me.id};
    if(row.parent_id===undefined)row.parent_id=payload.parent_id;
    DS.replies=DS.replies||[];
    DS.replies.push(row);
    ed.innerHTML='';
    replyTarget=null;updateReplyTarget();
    renderReplies(String(post.id));
    fillDiscuss(post);
    addExp(2);
    toast('回复成功');
    syncSendState();
    var sc=$('.cm-discuss-scroll');
    if(sc)sc.scrollTop=sc.scrollHeight;
  };
  var sendIt=function(){
    sb.from('software_discussions').insert([payload]).select('*').then(function(r){
      if(r&&r.error){done(false,null,r.error);return;}
      done(true,rows(r)[0]||null);
    }).catch(function(e){done(false,null,e);});
  };
  checkContent(html,'reply').then(function(res){
    if(res.status==='mute'||res.status==='ban'){
      applyPenalty(res);
      done(false,null,{message:'当前账号被限制发言，暂时不能回复'});
      return;
    }
    if(res.status==='block'){done(false,null,{message:modBlockMsg(res)});return;}
    if(res.status==='warn')modWarnToast(res);
    sendIt();
  });
}
/* ---------- 顶部统计：实时取自数据库（不再使用写死的成员基数） ---------- */
var STAT_LIVE={tut:null,q:null,dis:null,members:null};
function statSet(id,v){var el=$(id);if(el)el.textContent=v;}
function applyLiveStats(){
  var s=STAT_LIVE;
  if(s.tut!=null){statSet('#statTut',s.tut);statSet('#qTut',s.tut+' 篇精选');}
  if(s.q!=null){statSet('#statQ',s.q);statSet('#qQa',s.q+' 个提问');}
  if(s.dis!=null){statSet('#statDis',s.dis);statSet('#qDis',s.dis+' 条讨论');}
  if(s.members!=null)statSet('#statMembers',s.members);
}
/* 只取 id 列做计数：避免长文本走代理时的 U+FFFD 乱码，也把传输量压到最小 */
function statCount(table,extra){
  var u=BASE+'/rest/v1/'+table+'?select=id'+(extra||'');
  return fetch(u,{headers:{apikey:KEY,Authorization:'Bearer '+KEY},cache:'no-store'}).then(function(r){
    return r.ok?r.json():null;
  }).then(function(j){return Array.isArray(j)?j.length:null;}).catch(function(){return null;});
}
function refreshLiveStats(force){
  var now=Date.now();
  if(!force&&now-(refreshLiveStats._t||0)<10000)return Promise.resolve();
  refreshLiveStats._t=now;
  return Promise.all([
    statCount('tutorials'),
    statCount('questions'),
    statCount('software_discussions','&parent_id=is.null'), // 讨论只算主帖，跟帖不算
    statCount('profiles')                                   // 真实注册成员数
  ]).then(function(n){
    if(n[0]!=null)STAT_LIVE.tut=n[0];
    if(n[1]!=null)STAT_LIVE.q=n[1];
    if(n[2]!=null)STAT_LIVE.dis=n[2];
    if(n[3]!=null)STAT_LIVE.members=n[3];
    applyLiveStats();
  });
}
function startLiveStats(){
  refreshLiveStats(true);
  setInterval(function(){if(!document.hidden)refreshLiveStats();},60000);
  document.addEventListener('visibilitychange',function(){if(!document.hidden)refreshLiveStats(true);});
  window.addEventListener('focus',function(){refreshLiveStats();});
}
function updateStats(){
  var set=statSet;
  set('#statTut',DS.tutorials.length);set('#statQ',DS.questions.length);set('#statDis',DS.discussions.length);
  set('#qTut',DS.tutorials.length+' 篇精选');set('#qQa',DS.questions.length+' 个提问');set('#qDis',DS.discussions.length+' 条讨论');
  var members=new Set();
  DS.questions.forEach(function(x){if(x.user_id)members.add(x.user_id);});
  DS.discussions.forEach(function(x){if(x.user_id)members.add(x.user_id);});
  DS.replies.forEach(function(x){if(x&&x.user_id)members.add(x.user_id);});
  // 实时值未到之前，用内容里出现的用户数兜底；到达后用 profiles 表真实成员数覆盖
  set('#statMembers',STAT_LIVE.members!=null?STAT_LIVE.members:members.size);
  applyLiveStats();          // 防止后台治愈重绘把数字改回缓存值
  refreshLiveStats();        // 发帖/回答/回复后 loadAll 会走到这里，数字立即跟上
}

/* 统一条目模型 */
function allItems(){
  var list=[],rc=replyCountMap();
  DS.tutorials.forEach(function(x){list.push({type:'tutorial',id:x.id,title:x.title,summary:x.summary||textOf(x.content||''),cat:x.category||'教程',meta:x.meta,views:x.views||0,likes:x.likes||0,time:x.created_at,cover:x.cover||null,raw:x});});
  DS.questions.forEach(function(x){list.push({type:'qa',id:x.id,title:x.title,summary:textOf(x.body||''),cat:x.category||'问答',answers:x.answers_count||0,votes:x.votes||0,pinned:x.is_pinned,featured:x.is_featured,time:x.created_at,uid:x.user_id,raw:x});});
  DS.discussions.forEach(function(x){
    var d=splitDisc(x.content||'');
    var sw=String(x.software_id||''),cat='';
    if(sw.indexOf('community:')===0)cat=sw.slice(10)||'讨论';
    else if(sw&&sw!=='community')cat='软件';
    else cat='讨论';
    list.push({type:'discuss',id:x.id,title:d.title||'社区讨论',summary:d.text||d.title,cat:cat,likes:x.likes||0,replies:rc[String(x.id)]||0,pinned:!!x.is_pinned,time:x.created_at,uid:x.user_id,raw:x});
  });
  /* 开源软件统一只在软件库/开源分类页展示，不进社区资讯流（避免社区卡片出现「开源软件」标签） */
  DS.software.forEach(function(x){if(String(x.category||'').indexOf('开源软件')>=0)return;list.push({type:'news',id:x.id,title:x.name,summary:x.description||'',cat:x.category||'软件',downloads:x.downloads||0,views:x.views||0,icon:x.icon_url||null,time:x.created_at,raw:x});});
  (DS.announcements||[]).forEach(function(x){list.push({type:'notice',id:x.id,title:cleanTitle(x.title)||'社区公告',summary:textOf(x.content||''),cat:'公告',pinned:!!x.pinned,time:x.created_at,raw:x});});
  list.sort(function(a,b){
    var ap=((a.type==='notice'||a.type==='qa'||a.type==='discuss')&&a.pinned)?1:0,bp=((b.type==='notice'||b.type==='qa'||b.type==='discuss')&&b.pinned)?1:0;
    if(ap!==bp)return bp-ap;
    return new Date(b.time||0)-new Date(a.time||0);
  });
  return list;
}
function cleanTitle(t){return String(t||'').replace(/^#+\s*/,'').trim();}
/* 讨论帖：首个标题标签作为标题，其余作为正文；没有标题标签则取首行 */
function splitDisc(html){
  var d=document.createElement('div');
  d.innerHTML=clean(html);
  var h=d.querySelector('h1,h2,h3');
  var title='';
  if(h&&h.textContent.trim().length<=60){title=h.textContent.trim();h.parentNode&&h.parentNode.removeChild(h);}
  if(!title){
    var raw=(d.textContent||'').trim();
    if(raw&&!d.children.length){
      var lines=raw.split(/\n+/).map(function(s){return s.trim();}).filter(Boolean);
      var first=lines[0]||'';
      if(first){
        title=first.length>44?first.slice(0,44)+'…':first;
        var rest=lines.slice(1);
        d.innerHTML=rest.length?rest.map(function(p){return '<p>'+esc(p)+'</p>';}).join(''):'';
      }
    }else{
      var el=d.firstElementChild;
      while(el&&!el.textContent.trim())el=el.nextElementSibling;
      if(el&&el.tagName!=='IMG'){
        var ft=(el.textContent||'').replace(/\s+/g,' ').trim();
        if(ft&&ft.length<=60){title=ft;el.parentNode&&el.parentNode.removeChild(el);}
      }
    }
  }
  /* 清掉富文本编辑器留下的空段落（<p><br></p>），否则正文下方会多出一大块空白 */
  Array.prototype.slice.call(d.querySelectorAll('p,div')).forEach(function(el){
    if(/<(img|video|iframe)\b/i.test(el.innerHTML))return;
    if(!(el.textContent||'').trim())el.parentNode&&el.parentNode.removeChild(el);
  });
  return {title:title,html:d.innerHTML.trim(),text:(d.textContent||'').replace(/\s+/g,' ').trim()};
}
function kindLabel(t){return {tutorial:'📖 教程',qa:'💬 问答',discuss:'💭 讨论',news:'📢 资讯',notice:'📢 公告'}[t]||'内容';}
function itemHref(it){
  if(it.type==='tutorial')return '/tutorial/'+it.id+'.html';
  if(it.type==='news')return '/?page=list&id='+encodeURIComponent(it.id);
  return null;
}
function feedCard(it){
  var badges='';
  if(it.type==='qa'){
    if(it.pinned)badges+='<span class="cm-badge pin">📌 置顶</span>';
    if(it.featured)badges+='<span class="cm-badge feature">⭐ 精华</span>';
  }else if((it.type==='notice'||it.type==='discuss')&&it.pinned){
    badges+='<span class="cm-badge pin">📌 置顶</span>';
  }
  var cover='';
  if(it.type==='tutorial'&&it.cover)cover='<img class="cm-cover" src="'+escAttr(it.cover)+'" alt="'+escAttr(it.title)+'" loading="lazy" onerror="this.style.display=\'none\'">';
  var meta=[];
  if(it.type==='tutorial'){meta.push('👁 '+(it.views||0)+' 浏览');meta.push('👍 '+(it.likes||0)+' 赞');}
  else if(it.type==='qa'){meta.push('💬 '+(it.answers||0)+' 回答');meta.push('👍 '+(it.votes||0)+' 赞');}
  else if(it.type==='discuss'){meta.push('💬 '+(it.replies||0)+' 回复');meta.push('👍 '+(it.likes||0)+' 赞');}
  else if(it.type==='news'){meta.push('⬇ '+(it.downloads||0)+' 下载');meta.push('👁 '+(it.views||0)+' 浏览');}
  else if(it.type==='notice'){meta.push('📢 官方公告');}
  meta.push(ago(it.time));
  var foot='<div class="cm-card-foot">'+meta.map(function(m){return '<span>'+m+'</span>';}).join('')+'<span class="spacer"></span>';
  if(it.type==='qa'){
    var vd=isVoted('q:'+it.id);
    foot+='<button class="cm-vote'+(vd?' voted':'')+'" data-vote="'+escAttr(it.id)+'">'+(vd?'👍 已赞':'👍 '+(it.votes||0))+'</button>';
  }
  foot+='</div>';
  var cls={tutorial:'t-tutorial',qa:'t-qa',discuss:'t-discuss',news:'t-news',notice:'t-notice'}[it.type];
  return '<article class="cm-card '+cls+'" data-type="'+it.type+'" data-id="'+escAttr(it.id)+'">'+
    '<div class="cm-card-top">'+
      '<span class="cm-kind '+it.type+'">'+kindLabel(it.type)+'</span>'+
      (badges?'<span>'+badges+'</span>':'')+
      '<span class="cm-card-cat">'+esc(it.cat)+'</span>'+
      ((me&&it.uid&&String(it.uid)===String(me.id)&&(it.type==='qa'||it.type==='discuss'))?'<button type="button" class="cm-card-del" data-carddel="'+escAttr(it.id)+'" data-cardtype="'+it.type+'" title="删除"><i class="fas fa-trash"></i></button>':'')+
    '</div>'+
    cover+
    '<div class="cm-card-title">'+esc(it.title)+'</div>'+
    '<div class="cm-card-summary">'+esc(it.summary.slice(0,160))+'</div>'+
    foot+
  '</article>';
}
function hotScore(it){
  var s=(it.likes||0)*3+(it.answers||0)*4+(it.replies||0)*2+(it.votes||0)*2+(it.downloads||0)*0.05+(it.views||0)*0.01;
  var t=it.time?new Date(it.time).getTime():0;
  var days=t?Math.max(0,(Date.now()-t)/86400000):30;
  return s/(1+days/14); // 时间衰减：两周内权重减半，避免旧帖长期霸榜
}
function renderFeed(keep){
  var box=$('#cmList');
  var list=allItems();
  if(curFeed!=='all')list=list.filter(function(x){return x.type===curFeed;});
  if(curCat)list=list.filter(function(x){return (x.cat||'').indexOf(curCat)>=0;});
  if(keyword){var k=keyword.toLowerCase();list=list.filter(function(x){return (x.title+' '+x.summary).toLowerCase().indexOf(k)>=0;});}
  if(curSort==='hot'&&list.length>1){
    list.sort(function(a,b){
      var ap=((a.type==='notice'||a.type==='qa'||a.type==='discuss')&&a.pinned)?1:0,bp=((b.type==='notice'||b.type==='qa'||b.type==='discuss')&&b.pinned)?1:0;
      if(ap!==bp)return bp-ap;
      return hotScore(b)-hotScore(a)||(new Date(b.time||0)-new Date(a.time||0));
    });
  }
  if(!keep||shown<pageSize)shown=pageSize;
  updateResultInfo(list.length);
  if(!list.length){
    box.innerHTML='<div class="cm-empty"><div class="icon">🔍</div><h3>这里还没有内容</h3><p>换个频道或分类看看</p></div>';
    $('#cmLoadMore').style.display='none';
    return;
  }
  shown=Math.min(shown,list.length);
  box.innerHTML=list.slice(0,shown).map(feedCard).join('');
  $('#cmLoadMore').style.display=list.length>shown?'block':'none';
  bindCards();
}
function updateResultInfo(n){
  var el=$('#cmResultInfo');if(!el)return;
  var active=!!keyword||!!curCat;
  if(!active){el.hidden=true;el.innerHTML='';return;}
  el.hidden=false;
  el.innerHTML='找到 <b>'+n+'</b> 条内容'+(keyword?' · 关键词「'+esc(keyword)+'」':'')+(curCat?' · 分类「'+esc(curCat)+'」':'')+'<button type="button" id="cmClearFilter"><i class="fas fa-xmark"></i> 清除筛选</button>';
  var b=$('#cmClearFilter');
  if(b)b.onclick=function(){
    keyword='';curCat='';
    var si=$('#cmSearchInput');if(si)si.value='';
    var sc=$('#cmSearchClear');if(sc)sc.hidden=true;
    $$('#cmCatGrid button').forEach(function(x){x.classList.remove('active');});
    renderFeed();
  };
}
function bindCards(){
  $$('#cmList .cm-card').forEach(function(card){
    card.addEventListener('click',function(e){
      if(e.target.closest('[data-vote]')||e.target.closest('[data-carddel]'))return;
      var type=card.dataset.type,id=card.dataset.id;
      if(type==='qa')openDetail(id);
      else if(type==='notice')openNotice(id);
      else if(type==='discuss')openDiscuss(id);
      else{var href=itemHref({type:type,id:id});if(href)window.open(href,'_blank');}
    });
  });
  $$('#cmList [data-carddel]').forEach(function(btn){
    btn.addEventListener('click',function(e){
      e.stopPropagation();
      var t=btn.dataset.cardtype,id=btn.dataset.carddel;
      deleteContent(t==='qa'?'question':'post',id,function(){loadAll();});
    });
  });
  $$('#cmList [data-vote]').forEach(function(btn){
    btn.addEventListener('click',function(e){
      e.stopPropagation();
      if(!requireLogin())return;
      var id=btn.dataset.vote;
      if(isVoted('q:'+id)){toast('你已经赞过这个问题了','warning');return;}
      voteQuestion(id,function(n){
        markVoted('q:'+id);
        btn.textContent='👍 已赞';btn.classList.add('voted');
        toast('已点赞');addExp(2);
        (DS.questions||[]).forEach(function(q){if(String(q.id)===String(id)&&n!=null)q.votes=n;});
      });
    });
  });
}

/* ---------- 热榜 ---------- */
function renderRank(){
  var list=allItems().filter(function(x){return x.type==='tutorial'||x.type==='qa';});
  list.sort(function(a,b){var sa=(a.likes||0)+(a.answers||0)*2+(a.views||0)*0.01;var sb2=(b.likes||0)+(b.answers||0)*2+(b.views||0)*0.01;return sb2-sa;});
  list=list.slice(0,6);
  var box=$('#cmRankList');
  if(!list.length){box.innerHTML='<li style="color:var(--muted);font-size:.82rem;padding:10px 18px">暂无热度数据</li>';return;}
  box.innerHTML=list.map(function(it,i){
    var meta=it.type==='tutorial'?((it.views||0)+' 浏览'):((it.answers||0)+' 回答');
    return '<li data-type="'+it.type+'" data-id="'+escAttr(it.id)+'"><span class="cm-rank-num">'+(i+1)+'</span><div><div class="cm-rank-txt">'+esc(it.title)+'</div><div class="cm-rank-meta">'+kindLabel(it.type)+' · '+meta+'</div></div></li>';
  }).join('');
  $$('#cmRankList li[data-id]').forEach(function(li){
    li.addEventListener('click',function(){var it={type:li.dataset.type,id:li.dataset.id};if(it.type==='qa'){setFeed('qa');openDetail(it.id);}else{window.open(itemHref(it),'_blank');}});
  });
}

/* ---------- 签到 + 成长值（以云端 user_points / checkins 为准，跨设备同步） ---------- */
var LEVELS=[{min:0,name:'见习成员'},{min:100,name:'初级创作者'},{min:300,name:'活跃创作者'},{min:600,name:'资深创作者'},{min:1000,name:'社区达人'},{min:2000,name:'荣耀元老'}];
var EXP={uid:null,points:0,streak:0,last_checkin:null};
function expCacheKey(uid){return 'cm_exp_'+(uid||'guest');}
function streakCacheKey(uid){return 'cm_streak_'+(uid||'guest');}
function pad2(n){return n<10?'0'+n:''+n;}
function dateStr(d){return d.getFullYear()+'-'+pad2(d.getMonth()+1)+'-'+pad2(d.getDate());}
function todayStr(){return dateStr(new Date());}
function yesterdayStr(){var d=new Date();d.setDate(d.getDate()-1);return dateStr(d);}
function levelOf(exp){var lv=0;for(var i=0;i<LEVELS.length;i++){if(exp>=LEVELS[i].min)lv=i;}return lv;}
function expCacheWrite(){
  if(!EXP.uid)return;
  try{
    localStorage.setItem(expCacheKey(EXP.uid),String(EXP.points));
    localStorage.setItem(streakCacheKey(EXP.uid),String(EXP.streak));
    localStorage.setItem('cm_last_'+EXP.uid,EXP.last_checkin||'');
  }catch(e){}
}
function expSet(points,streak,last){
  EXP.points=parseInt(points,10)||0;
  EXP.streak=parseInt(streak,10)||0;
  EXP.last_checkin=last||null;
  expCacheWrite();
  renderCheckin();
}
function renderCheckin(){
  var exp=EXP.points||0,lv=levelOf(exp),cur=LEVELS[lv],next=LEVELS[lv+1];
  var el=function(id){return $(id);};
  if(el('#ciLevel'))el('#ciLevel').textContent='Lv.'+(lv+1)+' '+cur.name;
  if(el('#ciExp'))el('#ciExp').textContent=exp;
  if(el('#ciBar')){
    var pct=next?Math.round((exp-cur.min)/(next.min-cur.min)*100):100;
    el('#ciBar').style.width=Math.max(0,Math.min(100,pct))+'%';
  }
  if(el('#ciNext'))el('#ciNext').textContent=next?('再获 '+(next.min-exp)+' 成长值升级「'+next.name+'」'):'已达最高等级';
  /* 只有昨天或今天签过到，连续天数才算数，断签从 0 显示 */
  var today=todayStr(),yest=yesterdayStr(),last=EXP.last_checkin;
  var liveStreak=(last===today||last===yest)?(EXP.streak||0):0;
  if(el('#ciStreak'))el('#ciStreak').textContent='连续 '+liveStreak+' 天';
  var btn=el('#ciBtn');
  if(btn){
    var done=!!me&&last===today;
    if(btn.dataset.busy==='1')return;
    btn.textContent=done?'今日已签到 ✓':'签到领 +10 成长值';
    btn.classList.toggle('done',done);
  }
}
/* 拉取云端积分；旧版只存在本机的成长值在首次登录时一次性并入云端，避免数字回落 */
function loadPoints(){
  if(!me){
    EXP={uid:null,points:0,streak:0,last_checkin:null};
    renderCheckin();return Promise.resolve();
  }
  var uid=me.id;
  if(EXP.uid!==uid){
    EXP={uid:uid,points:parseInt(localStorage.getItem(expCacheKey(uid))||'0',10)||0,
         streak:parseInt(localStorage.getItem(streakCacheKey(uid))||'0',10)||0,
         last_checkin:localStorage.getItem('cm_last_'+uid)||null};
  }
  renderCheckin();
  if(!sb)return Promise.resolve();
  var localOld=parseInt(localStorage.getItem(expCacheKey(uid))||'0',10)||0;
  return sb.from('user_points').select('points,streak,last_checkin').eq('user_id',uid).maybeSingle().then(function(r){
    if(!me||me.id!==uid)return;
    if(!r||r.error)return; /* 网络失败先保留本机缓存 */
    var row=r.data||null;
    var pts=row?(parseInt(row.points,10)||0):0,str=row?(parseInt(row.streak,10)||0):0,last=row?row.last_checkin:null;
    var migKey='cm_exp_migrated_'+uid;
    var migrated=false;try{migrated=localStorage.getItem(migKey)==='1';}catch(e){}
    if(!migrated&&localOld>pts){
      var delta=Math.min(localOld-pts,5000);
      var nowIso=new Date().toISOString();
      return sb.from('user_points').upsert({user_id:uid,points:pts+delta,streak:str,last_checkin:last,updated_at:nowIso},{onConflict:'user_id'}).then(function(r2){
        if(me&&me.id===uid){
          if(r2&&r2.error){expSet(pts,str,last);}
          else{try{localStorage.setItem(migKey,'1');}catch(e){} expSet(pts+delta,str,last);}
        }
      });
    }
    expSet(pts,str,last);
  }).catch(function(){});
}
function addExp(n){
  if(!me||!n)return;
  var uid=me.id;
  if(EXP.uid!==uid){EXP.uid=uid;EXP.points=parseInt(localStorage.getItem(expCacheKey(uid))||'0',10)||0;}
  EXP.points=Math.max(0,(EXP.points||0)+n);expCacheWrite();renderCheckin();
  if(!sb)return;
  sb.from('user_points').select('points,streak,last_checkin').eq('user_id',uid).maybeSingle().then(function(r){
    if(r&&r.error)return;
    var row=r&&r.data;
    var base=row?(parseInt(row.points,10)||0):0,str=row?(rateInt(row.streak)):0,last=row?row.last_checkin:null;
    var nextPts=Math.max(0,base+n);
    return sb.from('user_points').upsert({user_id:uid,points:nextPts,streak:str,last_checkin:last,updated_at:new Date().toISOString()},{onConflict:'user_id'}).then(function(r2){
      if(r2&&r2.error)return;
      if(me&&me.id===uid&&EXP.last_checkin===last)expSet(nextPts,str,last);
    });
  }).catch(function(){});
}
function rateInt(v){return parseInt(v,10)||0;}
function doCheckin(){
  if(!me){toast('请先登录再签到','warning');openLogin();return;}
  var uid=me.id,btn=$('#ciBtn');
  if(btn&&btn.dataset.busy==='1')return;
  var today=todayStr(),yest=yesterdayStr();
  if(EXP.last_checkin===today){toast('今天已经签到过啦','warning');return;}
  if(!sb){toast('服务不可用，请刷新重试','error');return;}
  if(btn){btn.dataset.busy='1';btn.disabled=true;btn.textContent='签到中…';}
  var reset=function(){if(btn){btn.dataset.busy='';btn.disabled=false;}renderCheckin();};
  /* 先读云端最新状态：换设备也能看到今天已签到，不会重复加 */
  sb.from('user_points').select('points,streak,last_checkin').eq('user_id',uid).maybeSingle().then(function(r){
    if(r&&r.error){reset();toast('签到失败：'+friendly(r.error),'error');return;}
    var row=r&&r.data;
    if(row&&row.last_checkin===today){
      reset();expSet(row.points,row.streak,row.last_checkin);
      toast('今天已经签到过啦','warning');return;
    }
    var curPts=row?(parseInt(row.points,10)||0):0;
    var newStreak=(row&&row.last_checkin===yest)?((parseInt(row.streak,10)||0)+1):1;
    var earned=10,newPts=curPts+earned;
    return sb.from('checkins').insert([{user_id:uid,checkin_date:today,points_earned:earned,streak:newStreak}]).then(function(ins){
      if(ins&&ins.error){
        if(ins.error.code==='23505'||/duplicate key|unique/i.test(ins.error.message||'')){
          reset();loadPoints();toast('今天已经签到过啦','warning');return;
        }
        reset();toast('签到失败：'+friendly(ins.error),'error');return;
      }
      return sb.from('user_points').upsert({user_id:uid,points:newPts,streak:newStreak,last_checkin:today,updated_at:new Date().toISOString()},{onConflict:'user_id'}).then(function(up){
        reset();
        if(up&&up.error){toast('签到失败：'+friendly(up.error),'error');return;}
        expSet(newPts,newStreak,today);
        toast('签到成功，+'+earned+' 成长值','success');
      });
    });
  }).catch(function(e){reset();toast('签到失败：'+friendly(e),'error');});
}
function bindCheckin(){
  var btn=$('#ciBtn');if(btn)btn.addEventListener('click',doCheckin);
  var q=$('#quickCheckin');if(q)q.addEventListener('click',function(){doCheckin();$('#ciBtn').scrollIntoView({behavior:'smooth',block:'center'});});
}

/* ---------- 频道/分类切换 ---------- */
function setFeed(f,opts){
  opts=opts||{};
  if(!$('#cmDetail').classList.contains('hidden'))closeDetail(true);
  curFeed=f;
  $$('#cmTabs .cm-tab').forEach(function(t){t.classList.toggle('active',t.dataset.feed===f);});
  if(f==='qa')curCat='';
  shown=pageSize;
  renderFeed();
  if(!opts.silent){setUrlParam('feed',f==='all'?'':f);setUrlParam('post',null);}
  if(!opts.noScroll)$('#cmListWrap').scrollIntoView({behavior:'smooth',block:'start'});
}
function bindNav(){
  $$('#cmTabs .cm-tab').forEach(function(t){t.addEventListener('click',function(){setFeed(t.dataset.feed);});});
  $$('#cmQuick [data-nav]').forEach(function(q){
    q.addEventListener('click',function(){
      var nav=q.dataset.nav;
      if(nav==='rank'){$('.cm-rank-card').scrollIntoView({behavior:'smooth',block:'center'});return;}
      setFeed(nav==='tutorial'?'tutorial':nav==='qa'?'qa':nav==='discuss'?'discuss':nav==='news'?'news':'all');
    });
  });
  $$('#cmCatGrid button').forEach(function(b){
    b.addEventListener('click',function(){
      var cat=b.dataset.cat;
      curCat=(curCat===cat?'':cat);
      $$('#cmCatGrid button').forEach(function(x){x.classList.toggle('active',x.dataset.cat===curCat);});
      shown=pageSize;renderFeed();
      $('#cmListWrap').scrollIntoView({behavior:'smooth',block:'start'});
    });
  });
  $$('#cmSort button').forEach(function(b){
    b.addEventListener('click',function(){
      curSort=b.dataset.sort==='hot'?'hot':'new';
      $$('#cmSort button').forEach(function(x){x.classList.toggle('active',x.dataset.sort===curSort);});
      shown=pageSize;renderFeed();
    });
  });
  var si=$('#cmSearchInput'),sc=$('#cmSearchClear'),st;
  if(si){
    si.addEventListener('input',function(){
      if(sc)sc.hidden=!si.value;
      clearTimeout(st);st=setTimeout(function(){keyword=si.value.trim();shown=pageSize;renderFeed();},300);
    });
  }
  if(sc)sc.addEventListener('click',function(){
    si.value='';keyword='';sc.hidden=true;shown=pageSize;renderFeed();si.focus();
  });
  var lm=$('#cmLoadMore');if(lm)lm.addEventListener('click',function(){shown+=pageSize;renderFeed(true);});
}

/* ---------- 问答详情：先渲染首屏，再后台治愈乱码 ---------- */
function openDetail(id,fromUrl){
  cache.qid=id;
  if(!fromUrl)setUrlParam('post',id);
  var mk=function(){return sb.from('questions').select('*').eq('id',id);};
  Promise.resolve(mk()).then(function(r){
    var q=pickOne(r);
    if(r.error||!q){
      if(fromUrl)setUrlParam('post',null); // 已删除的分享链接：清掉失效参数，回到列表
      toast('该内容已被删除或不存在','warning');
      closeDetail(true);
      return;
    }
    renderDetail(q,id,false);
    if(deepFfd(q)){
      var keys=Object.keys(q),flip=0;
      var mk2=function(){
        var list=(flip++%2)?keys:keys.slice().reverse();
        return sb.from('questions').select(list.join(',')).eq('id',id);
      };
      retryMerge(mk2,4).then(function(b){
        if(!b||!b.data||!b.data.length)return;
        if(String(cache.qid)!==String(id))return;
        var q2=b.data[0];
        if(ffdCount(q2)>=ffdCount(q))return;
        renderDetail(q2,id,true);
      });
    }
  });
}
function renderDetail(q,id,isHeal){
  cache.q=q;
  /* 补字重渲染时不丢用户已经写了一半的回答 */
  var ansDraft=(isHeal&&$('#cmAnswerInline'))?$('#cmAnswerInline').innerHTML:'';
  if(!isHeal)bumpQuestionView(id,q.views);
  $('#cmListWrap').classList.add('hidden');
  var d=$('#cmDetail');
  d.innerHTML=
    '<button class="cm-back" id="cmBack"><i class="fas fa-arrow-left"></i> 返回列表</button>'+
    '<div class="cm-detail">'+
      '<div class="cm-card-top"><span class="cm-kind qa">💬 问答</span><span class="cm-card-cat">'+esc(q.category||'其他')+'</span>'+(q.is_pinned?'<span class="cm-badge pin">📌 置顶</span>':'')+(q.is_featured?'<span class="cm-badge feature">⭐ 精华</span>':'')+'</div>'+
      '<div class="cm-q-title">'+esc(q.title)+'</div>'+
      '<div class="cm-q-meta"><span>👁 '+((parseInt(q.views,10)||0)+1)+' 浏览</span><span>💬 '+(q.answers_count||0)+' 回答</span><span>'+ago(q.created_at)+'</span></div>'+
      '<div class="cm-q-body">'+clean(q.body)+'</div>'+
      '<div class="cm-q-actions"><button class="btn btn-sm'+(isVoted('q:'+id)?' voted':'')+'" id="cmVoteQ">'+(isVoted('q:'+id)?'👍 已赞':'👍 '+(q.votes||0))+'</button><button class="btn btn-sm btn-primary" id="cmAnswerBtn"><i class="fas fa-pen"></i> 写回答</button><button class="btn btn-sm" id="cmShare"><i class="fas fa-link"></i> 复制链接</button><button class="btn btn-sm" id="cmReportQ">举报</button>'+((me&&q.user_id&&String(q.user_id)===String(me.id))?'<button class="btn btn-sm cm-del" id="cmDelQ"><i class="fas fa-trash"></i> 删除</button>':'')+'</div>'+
      '<h3 class="cm-section-title">💬 全部回答 <span id="ansCount">'+(q.answers_count||0)+'</span></h3>'+
      '<div id="cmAnswers"><div class="cm-skel"></div></div>'+
      '<div class="cm-answer-inline" id="cmAnswerInlineWrap">'+
        '<div class="cm-answer-inline-head"><b>✍️ 写下你的回答</b><span id="cmAnsWho">'+(me?'当前身份：'+esc(userName(me.id)):'登录后即可回答')+'</span></div>'+
        '<div class="cm-reply-input cm-answer-input" id="cmAnswerInline" contenteditable="true" role="textbox" aria-label="回答内容" data-ph="分享你的解决方法或经验，支持 Ctrl+Enter 发布…"></div>'+
        '<div class="cm-reply-bar"><span class="cm-reply-tip">Ctrl + Enter 快速发布</span><button class="btn btn-sm btn-primary" id="cmAnswerSendBtn"><i class="fas fa-paper-plane"></i> 发布回答</button></div>'+
      '</div>'+
    '</div>';
  d.classList.remove('hidden');
  $('#cmBack').onclick=function(){closeDetail();};
  $('#cmVoteQ').onclick=function(){
    if(!requireLogin())return;
    if(isVoted('q:'+id)){toast('你已经赞过这个问题了','warning');return;}
    voteQuestion(id,function(n){
      markVoted('q:'+id);
      $('#cmVoteQ').textContent='👍 已赞';$('#cmVoteQ').classList.add('voted');
      if(n!=null&&cache.q)cache.q.votes=n;
      toast('已点赞');addExp(2);
    });
  };
  $('#cmAnswerBtn').onclick=function(){focusAnswerInline();};
  if($('#cmDelQ'))$('#cmDelQ').onclick=function(){
    deleteContent('question',id,function(){setUrlParam('post',null);closeDetail(true);loadAll();});
  };
  bindAnswerInline(id);
  if(ansDraft){var ad=$('#cmAnswerInline');if(ad)ad.innerHTML=ansDraft;}
  if($('#cmShare'))$('#cmShare').onclick=function(){
    copyText(location.origin+'/community.html?post='+encodeURIComponent(id)).then(function(){toast('链接已复制，可直接分享','success');}).catch(function(){toast('复制失败，请手动复制地址栏链接','warning');});
  };
  var rq=$('#cmReportQ');
  if(rq){
    var ownQ=!!(me&&q.user_id&&String(q.user_id)===String(me.id));
    var doneQ=isReported('question',id);
    rq.style.display=ownQ?'none':'';
    rq.disabled=doneQ;
    rq.textContent=doneQ?'已举报':'举报';
    rq.onclick=function(){openReport('question',id,q.user_id);};
  }
  if(!isHeal){loadAnswers(id);window.scrollTo({top:0,behavior:'smooth'});}
  else if($('#cmAnswers .cm-skel'))loadAnswers(id);
}
/* ---------- 问答详情内联回答框 ---------- */
function plainPaste(e){
  e.preventDefault();
  var t=(e.clipboardData||window.clipboardData).getData('text/plain');
  document.execCommand('insertText',false,t);
}
function focusAnswerInline(){
  if(!requireLogin())return;
  var ed=$('#cmAnswerInline');
  if(!ed)return;
  ed.scrollIntoView({behavior:'smooth',block:'center'});
  setTimeout(function(){ed.focus();},260);
}
function bindAnswerInline(qid){
  var ed=$('#cmAnswerInline'),btn=$('#cmAnswerSendBtn');
  if(btn)btn.onclick=function(){sendAnswerInline(qid);};
  if(ed){
    ed.addEventListener('keydown',function(e){if((e.ctrlKey||e.metaKey)&&e.key==='Enter'){e.preventDefault();sendAnswerInline(qid);}});
    ed.addEventListener('paste',plainPaste);
  }
}
function sendAnswerInline(qid){
  if(!me){toast('登录后才能回答','warning');openLogin();return;}
  var ed=$('#cmAnswerInline');if(!ed)return;
  var html=clean(ed.innerHTML);
  if(!textOf(html)){toast('先写点内容再发布吧','warning');ed.focus();return;}
  if(textOf(html).length>4000){toast('回答太长了，精简到 4000 字以内','warning');return;}
  var btn=$('#cmAnswerSendBtn');if(btn&&btn.disabled)return;
  var old=btn?btn.innerHTML:'';if(btn){btn.disabled=true;btn.innerHTML='发布中…';}
  var done=function(ok,err){
    if(btn){btn.disabled=false;btn.innerHTML=old;}
    if(!ok){toast('发布失败：'+friendly(err),'error');return;}
    ed.innerHTML='';toast('回答已发布，感谢分享');addExp(5);
    var c=$('#ansCount');var shown=c?(parseInt(c.textContent,10)||0)+1:null;
    if(c)c.textContent=shown;
    loadAnswers(qid);
    syncAnswerCount(qid,shown);
  };
  var sendIt=function(){
    sb.from('answers').insert([{question_id:qid,body:html,votes:0}]).then(function(r){
      if(r&&r.error){done(false,r.error);return;}
      done(true);
    }).catch(function(e){done(false,e);});
  };
  checkContent(html,'answer').then(function(res){
    if(res.status==='mute'||res.status==='ban'){applyPenalty(res);done(false,{message:'当前账号被限制发言，暂时不能回答'});return;}
    if(res.status==='block'){done(false,{message:modBlockMsg(res)});return;}
    if(res.status==='warn')modWarnToast(res);
    sendIt();
  });
}
function closeDetail(fromUrl){
  $('#cmDetail').classList.add('hidden');$('#cmDetail').innerHTML='';
  $('#cmListWrap').classList.remove('hidden');renderFeed();
  if(!fromUrl)setUrlParam('post',null);
}
function copyText(text){
  if(navigator.clipboard&&navigator.clipboard.writeText)return navigator.clipboard.writeText(text);
  return new Promise(function(res,rej){
    try{
      var ta=document.createElement('textarea');ta.value=text;ta.style.position='fixed';ta.style.opacity='0';
      document.body.appendChild(ta);ta.select();document.execCommand('copy');document.body.removeChild(ta);res();
    }catch(e){rej(e);}
  });
}
function loadAnswers(qid){
  healQuery(function(){return sb.from('answers').select('*').eq('question_id',qid).order('created_at',{ascending:true});},3).then(function(res){
    var box=$('#cmAnswers');if(!box)return;
    var data=rows(res);
    if(!data.length){box.innerHTML='<div class="cm-empty" style="padding:30px"><div class="icon">🪑</div><p>还没有回答，快来抢沙发！</p></div>';return;}
    box.innerHTML=data.map(function(a){
      var vd=isVoted('a:'+a.id);
      var ownA=!!(me&&a.user_id&&String(a.user_id)===String(me.id));
      var repA=ownA?'':(isReported('answer',a.id)
        ?'<button type="button" class="cm-answer-report" disabled>已举报</button>'
        :'<button type="button" class="cm-answer-report" data-areport="'+escAttr(a.id)+'">举报</button>');
      var delA=ownA?'<button type="button" class="cm-answer-del" data-adel="'+escAttr(a.id)+'">删除</button>':'';
      return '<div class="cm-answer"><div class="cm-answer-meta"><span>🙋 匿名用户</span><span>'+ago(a.created_at)+'</span></div>'+
        '<div class="cm-answer-body">'+clean(a.body)+'</div>'+
        '<div class="cm-answer-foot"><button class="cm-vote'+(vd?' voted':'')+'" data-avote="'+escAttr(a.id)+'">'+(vd?'👍 已赞':'👍 '+(a.votes||0))+'</button>'+repA+delA+'</div></div>';
    }).join('');
    $$('[data-areport]',box).forEach(function(btn){
      btn.onclick=function(){
        var aid=btn.dataset.areport;
        var ans=data.filter(function(x){return String(x.id)===String(aid);})[0];
        openReport('answer',aid,ans?ans.user_id:null);
      };
    });
    $$('[data-avote]',box).forEach(function(btn){
      btn.onclick=function(){
        if(!requireLogin())return;
        var id=btn.dataset.avote;
        if(isVoted('a:'+id)){toast('你已经赞过这条回答了','warning');return;}
        voteAnswer(id,function(){
          markVoted('a:'+id);
          btn.textContent='👍 已赞';btn.classList.add('voted');
        });
      };
    });
    $$('[data-adel]',box).forEach(function(btn){
      btn.onclick=function(){
        var id=btn.dataset.adel;
        deleteContent('answer',id,function(){
          loadAnswers(qid); // 刷新回答列表与问题回答数
          var ac=$('#ansCount');if(ac)ac.textContent=Math.max(0,(parseInt(ac.textContent,10)||0)-1);
          loadAll();
        });
      };
    });
  });
}

/* ---------- 作者删除自己的内容 ----------
   p_type: question/answer/post/reply；RPC 内部严格校验 user_id=auth.uid()，只能删自己的。
   onDone 由调用方传入，删除成功后刷新对应视图。 */
function deleteContent(p_type,p_id,onDone){
  if(!requireLogin())return;
  if(!window.confirm('确定删除吗？删除后无法恢复。'))return;
  sb.rpc('delete_own_content',{p_type:p_type,p_id:String(p_id)}).then(function(r){
    if(r.error){
      var m=(r.error.message||'');
      if(/只能删除自己的内容|42501/i.test(m))toast('只能删除自己的内容','error');
      else if(/PGRST202|could not find the function|does not exist/i.test(m))toast('删除功能还没开启（管理员尚未执行建表 SQL）','error');
      else toast('删除失败：'+friendly(r.error),'error');
      return;
    }
    toast('已删除');
    if(typeof onDone==='function')onDone();
  });
}
function authMsg(t,ok){var el=$('#cmAuthMsg');if(!el)return;el.textContent=t||'';el.className='cm-auth-msg'+(ok?' ok':'');}
function setAuthMode(m){
  var mode=m==='register'?'register':'login';
  var hidden=$('#cmAuthMode');if(hidden)hidden.value=mode;
  $$('.cm-auth-tab').forEach(function(t){var on=t.dataset.authmode===mode;t.classList.toggle('active',on);t.setAttribute('aria-selected',on?'true':'false');});
  var title=$('#cmAuthTitle'),sub=$('#cmAuthSub'),btn=$('#cmAuthBtnText'),alt=$('#cmAuthAlt'),pw=$('#cmAuthPw');
  if(title)title.textContent=mode==='register'?'创建账号':'欢迎回来';
  if(sub)sub.textContent=mode==='register'?'注册后即可发帖、回答与签到':'登录乐哲社区，参与讨论与互助';
  if(btn)btn.textContent=mode==='register'?'注册':'登录';
  if(pw)pw.setAttribute('autocomplete',mode==='register'?'new-password':'current-password');
  if(alt){
    alt.innerHTML=mode==='register'?'已有账号？<button type="button" id="cmAuthSwitch">去登录</button>':'还没有账号？<button type="button" id="cmAuthSwitch">立即注册</button>';
    var sw=$('#cmAuthSwitch');if(sw)sw.onclick=function(){setAuthMode(mode==='register'?'login':'register');};
  }
  authMsg('');
}
function openLogin(){setAuthMode('login');openModal('#cmLoginModal');setTimeout(function(){var e=$('#cmAuthEmail');if(e&&!e.value)e.focus();},120);}
function closeLogin(){closeModal('#cmLoginModal');}
function openAnswer(qid){$('#cmAnswerModal').dataset.qid=qid;openModal('#cmAnswerModal');setTimeout(function(){var b=$('#cmAnswerBody');if(b)b.focus();},120);}
function closeAnswer(){closeModal('#cmAnswerModal');}
function friendly(err){
  if(!err)return '操作失败';
  var m=(err.message||String(err)).toLowerCase();
  if(/invalid login credentials|invalid credentials/i.test(m))return '邮箱或密码错误';
  if(/email not confirmed/i.test(m))return '邮箱尚未验证，请查收邮件';
  if(/user already registered/i.test(m))return '该邮箱已注册，请直接登录';
  if(/weak password/i.test(m))return '密码强度不足';
  if(/rate limit|too many/i.test(m))return '操作过于频繁，稍后再试';
  if(/network|fetch failed|failed to fetch/i.test(m))return '网络异常，请重试';
  if(/23502|null value in column/i.test(m))return '有必填内容没写进去，请刷新页面后重试';
  if(/23503|foreign key/i.test(m))return '关联数据不存在，请刷新页面后重试';
  return err.message||'操作失败';
}
function bindModals(){
  if($('#cmDiscussClose'))$('#cmDiscussClose').onclick=closeDiscuss;
  if($('#cmDiscussOk'))$('#cmDiscussOk').onclick=closeDiscuss;
  var cl=$('#cmActShare');
  if(cl)cl.onclick=shareDiscuss;
  var vb=$('#cmVotePost');
  if(vb)vb.onclick=function(e){e.preventDefault();if(curDiscussId!=null)toggleLike(curDiscussId,vb);};
  var fb=$('#cmActFav');
  if(fb)fb.onclick=toggleFav;
  /* 举报：帖子 / 评论 / 提问 / 回答 */
  var rpBtn=$('#cmActReport');
  if(rpBtn)rpBtn.onclick=function(e){e.preventDefault();if(curDiscussId!=null)openReport('post',curDiscussId,curDiscussAuthor);};
  if($('#cmReportClose'))$('#cmReportClose').onclick=closeReport;
  if($('#cmReportCancel'))$('#cmReportCancel').onclick=closeReport;
  $$('#cmReportReasons .cm-report-reason').forEach(function(b){
    b.onclick=function(){reportReason=b.dataset.reason||'';paintReportReason();};
  });
  var rDet=$('#cmReportDetail');
  if(rDet)rDet.addEventListener('input',function(){var c=$('#cmReportCount');if(c)c.textContent=rDet.value.length;});
  if($('#cmReportSubmit'))$('#cmReportSubmit').onclick=submitReport;
  var ac=$('#cmActComment');
  if(ac)ac.onclick=function(){
    var ed=$('#cmReplyInput');
    if(ed){ed.focus();ed.scrollIntoView({behavior:'smooth',block:'nearest'});}
  };
  var sortBtn=$('#cmReplySort');
  if(sortBtn)sortBtn.onclick=function(){
    replySort=replySort==='time'?'hot':'time';
    sortBtn.innerHTML=(replySort==='time'?'按时间':'按热度')+' <i class="fas fa-angle-down"></i>';
    if(curDiscussId!=null)renderReplies(curDiscussId);
  };
  /* 讨论区回复：发送按钮 / Ctrl+Enter / 取消"回复某人" */
  var rSend=$('#cmReplySend');if(rSend)rSend.onclick=sendReply;
  var rCancel=$('#cmReplyCancel');
  if(rCancel)rCancel.onclick=function(){replyTarget=null;updateReplyTarget();};
  var rInput=$('#cmReplyInput');
  if(rInput){
    rInput.addEventListener('keydown',function(e){if((e.ctrlKey||e.metaKey)&&e.key==='Enter'){e.preventDefault();sendReply();}});
    rInput.addEventListener('paste',function(e){if(mediaPaste(e,rInput))return;plainPaste(e);});
    rInput.addEventListener('input',function(){
      if(rInput.innerHTML==='<br>')rInput.innerHTML='';
      caretSave(rInput);
      syncSendState();
    });
    ['keyup','click','blur'].forEach(function(t){rInput.addEventListener(t,function(){caretSave(rInput);});});
    bindDrop(rInput);
    var eb=$('#cmReplyEmoji');
    if(eb){
      eb.addEventListener('mousedown',function(e){e.preventDefault();});
      eb.onclick=function(){openEmoji(eb,rInput);};
    }
    var ib=$('#cmReplyImg');
    if(ib){
      ib.addEventListener('mousedown',function(e){e.preventDefault();});
      ib.onclick=function(){pickFor(rInput);};
    }
  }
  syncSendState();
  if($('#cmAnswerClose'))$('#cmAnswerClose').onclick=closeAnswer;
  if($('#cmAnswerCancel'))$('#cmAnswerCancel').onclick=closeAnswer;
  if($('#cmLoginClose'))$('#cmLoginClose').onclick=closeLogin;
  if($('#cmNoticeClose'))$('#cmNoticeClose').onclick=closeNotice;
  if($('#cmNoticeOk'))$('#cmNoticeOk').onclick=closeNotice;
  $$('.cm-auth-tab').forEach(function(t){t.onclick=function(){setAuthMode(t.dataset.authmode);};});
  var eye=$('#cmAuthEye');
  if(eye)eye.onclick=function(){
    var inp=$('#cmAuthPw'),show=inp.type==='password';
    inp.type=show?'text':'password';
    eye.innerHTML='<i class="fas fa-eye'+(show?'-slash':'')+'"></i>';
    inp.focus();
  };
  $$('.cm-modal').forEach(function(m){m.addEventListener('click',function(e){
    if(e.target!==m)return;
    if(m.id==='cmDiscussModal'){closeDiscuss();return;}
    m.classList.remove('open');
    if(!$$('.cm-modal.open').length)document.body.classList.remove('cm-lock');
  });});
  $$('.cm-editor-tools button').forEach(function(b){
    var media=b.dataset.media;
    if(media){
      b.addEventListener('mousedown',function(e){e.preventDefault();});
      b.onclick=function(){
        var ed=b.closest('.cm-editor').querySelector('.cm-editor-content');
        if(media==='emoji')openEmoji(b,ed);else pickFor(ed);
      };
      return;
    }
    b.onclick=function(){
      var ed=b.closest('.cm-editor').querySelector('.cm-editor-content');ed.focus();
      var cmd=b.dataset.cmd;
      if(cmd==='createLink'){var u=prompt('输入链接地址：','https://');if(u)document.execCommand('createLink',false,u);}
      else document.execCommand(cmd,false,null);
    };
  });
  var authForm=$('#cmAuthForm');
  if(authForm)authForm.addEventListener('submit',function(e){
    e.preventDefault();
    var email=$('#cmAuthEmail').value.trim(),pw=$('#cmAuthPw').value,mode=$('#cmAuthMode').value;
    if(!email){authMsg('请输入邮箱');$('#cmAuthEmail').focus();return;}
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){authMsg('邮箱格式不正确');$('#cmAuthEmail').focus();return;}
    if(!pw||pw.length<6){authMsg('密码至少 6 位');$('#cmAuthPw').focus();return;}
    var btn=$('#cmAuthSubmit'),txt=$('#cmAuthBtnText');
    btn.disabled=true;var label=txt.textContent;txt.textContent=mode==='register'?'注册中…':'登录中…';authMsg('');
    var p=mode==='register'?sb.auth.signUp({email:email,password:pw}):sb.auth.signInWithPassword({email:email,password:pw});
    p.then(function(r){
      btn.disabled=false;txt.textContent=label;
      if(r.error){authMsg(friendly(r.error));return;}
      if(mode==='register'&&r.data&&r.data.user&&!r.data.session){authMsg('注册成功，请查收验证邮件后再登录',true);return;}
      closeLogin();toast(mode==='register'?'注册成功，已自动登录':'登录成功','success');
    }).catch(function(err){btn.disabled=false;txt.textContent=label;authMsg(friendly(err));});
  });
  var ab=$('#cmAnswerBody');
  if(ab){
    ab.addEventListener('paste',function(e){if(mediaPaste(e,ab))return;
      var t=(e.clipboardData||window.clipboardData);if(!t)return;
      e.preventDefault();document.execCommand('insertText',false,t.getData('text/plain'));
    });
    ['keyup','click','blur'].forEach(function(t){ab.addEventListener(t,function(){caretSave(ab);});});
    bindDrop(ab);
  }
  $('#cmAnswerSubmit').onclick=function(){
    var qid=$('#cmAnswerModal').dataset.qid;
    var ed=$('#cmAnswerBody'),body=ed.innerHTML,bodyText=ed.innerText.trim();
    if(!bodyText&&!/<img\b/i.test(body)){toast('请填写回答内容','warning');return;}
    var btn=this;btn.disabled=true;btn.textContent='提交中…';
    var reset=function(){btn.disabled=false;btn.textContent='发布回答';};
    var sendIt=function(){
      sb.from('answers').insert([{question_id:qid,body:clean(body),votes:0}]).then(function(r){
        reset();
        if(r.error){toast('回答失败：'+friendly(r.error),'error');return;}
        closeAnswer();$('#cmAnswerBody').innerHTML='';toast('回答成功！');addExp(5);
        var cq=cache&&cache.q&&String(cache.q.id)===String(qid)?cache.q.answers_count:null;
        loadAnswers(qid);loadAll();
        syncAnswerCount(qid,cq!=null?((parseInt(cq,10)||0)+1):null);
      }).catch(function(e){reset();toast('回答失败：'+friendly(e),'error');});
    };
    checkContent(clean(body),'answer').then(function(res){
      if(res.status==='mute'||res.status==='ban'){reset();applyPenalty(res);toast('当前账号被限制发言，暂时不能回答','error');return;}
      if(res.status==='block'){reset();toast(modBlockMsg(res),'error');return;}
      if(res.status==='warn')modWarnToast(res);
      sendIt();
    });
  };
}

/* ---------- 主题 ---------- */
function applyTheme(){
  var t=localStorage.getItem('theme')||'light';
  document.documentElement.setAttribute('data-theme',t);
  var btn=$('#headerThemeBtn');
  if(btn)btn.innerHTML='<i class="fas fa-'+(t==='dark'?'sun':'moon')+'"></i>';
}
function bindTheme(){
  var btn=$('#headerThemeBtn');
  if(btn)btn.onclick=function(){
    var t=document.documentElement.getAttribute('data-theme')==='dark'?'light':'dark';
    localStorage.setItem('theme',t);document.documentElement.setAttribute('data-theme',t);
    btn.innerHTML='<i class="fas fa-'+(t==='dark'?'sun':'moon')+'"></i>';
  };
}

/* ---------- 横幅动态背景已移除（保留纯 CSS 场景，减少绘制开销） ---------- */

/* 从 URL 参数 ?feed= 定位频道、?post= 直达帖子，供分享与浏览器前进后退 */
function applyFeedFromUrl(){
  try{
    var q=new URLSearchParams(location.search);
    var f=q.get('feed');
    var allowed={tutorial:1,qa:1,discuss:1,news:1,all:1};
    if(f&&allowed[f]){
      curFeed=f;
      if(f==='qa')curCat='';
      $$('#cmTabs .cm-tab').forEach(function(t){t.classList.toggle('active',t.dataset.feed===f);});
    }
    var p=q.get('post');
    if(p)pendingPost=p;
  }catch(e){}
}
function bindGlobal(){
  document.addEventListener('keydown',function(e){
    if(e.key==='Escape'||e.keyCode===27)closeTopModal();
  });
  window.addEventListener('popstate',function(){
    try{
      var q=new URLSearchParams(location.search);
      var f=q.get('feed')||'all';
      var allowed={tutorial:1,qa:1,discuss:1,news:1,all:1};
      if(!allowed[f])f='all';
      if(f!==curFeed){
        curFeed=f;
        $$('#cmTabs .cm-tab').forEach(function(t){t.classList.toggle('active',t.dataset.feed===f);});
        shown=pageSize;renderFeed();
      }
      var p=q.get('post');
      if(p)openPost(p,true);
      else if(!$('#cmDetail').classList.contains('hidden'))closeDetail(true);
    }catch(e){}
  });
}

/* 发布页跳回时携带的提示 */
function flash(){
  try{
    var raw=sessionStorage.getItem('cm_flash');
    if(!raw)return;
    sessionStorage.removeItem('cm_flash');
    var o=JSON.parse(raw);
    setTimeout(function(){toast(o.msg||'操作成功',o.type||'success');},500);
  }catch(e){}
}

applyTheme();bindTheme();bindModals();bindNav();bindCheckin();renderCheckin();bindGlobal();initMediaUI();initSb();applyFeedFromUrl();flash();startLiveStats();
})();
