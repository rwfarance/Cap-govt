// The A4 PDF of a drafted record: pdf-lib, Times, A4 with 25.4 mm margins, in the house format.
// The Worker renders it (so the stored A4 copy always matches the record); the page imports the same file.
const MONTHS=['January','February','March','April','May','June','July','August','September','October','November','December'];
const fmtDate=s=>{const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(s||'');return m?`${MONTHS[+m[2]-1]} ${+m[3]}, ${m[1]}`:''};
const lines=s=>String(s||'').split('\n').map(x=>x.trim()).filter(Boolean);
const SMALL=/^(of|and|the|for|a|an|to|in|on|or|by)$/;
const titleCase=s=>String(s||'').toLowerCase().split(' ').map((w,i)=>i&&SMALL.test(w)?w:w.replace(/^([^a-z]*)([a-z])/,(m,p,c)=>p+c.toUpperCase())).join(' ');
const dispName=d=>d.name||titleCase(lines(d.title).join(' ').replace(/\{[^}]*\}/g,'').trim())||'Untitled document';
const LEAD=/^(WHEREAS,|NOW,? THEREFORE,? BE IT (?:AGREED|ENACTED|RESOLVED)|BE IT (?:AGREED|ENACTED|RESOLVED)|Section\s+\d+\.|(?:(?:EXECUTION|ENACTMENT) AND SIGNATURES?\s+)?IN WITNESS WHEREOF,?)/;
export async function makeA4(d,PDFLib){
  const{PDFDocument,StandardFonts,rgb,pushGraphicsState,popGraphicsState,beginText,endText,setFillingColor,setFontAndSize,setTextMatrix,showText}=PDFLib;
  // Fixed dates and no random parts: the same record always gives byte-identical PDF.
  const doc=await PDFDocument.create({updateMetadata:false});
  const F={r:await doc.embedFont(StandardFonts.TimesRoman),b:await doc.embedFont(StandardFonts.TimesRomanBold),i:await doc.embedFont(StandardFonts.TimesRomanItalic)};
  const PW=595.28,PH=841.89,M=72,TW=PW-2*M,INK=rgb(.067,.067,.067),BLUE=rgb(.29,.525,.91),RED=rgb(.81,.165,.19),NAVY=rgb(.106,.165,.29);
  const okc=new Map(),lost=new Set();   // letters the standard fonts cannot show are printed as '?', and reported
  // Text is composed (NFC), so an accent typed as a separate mark joins its letter; every kind of space (tabs,
  // em and thin spaces…) is a plain space; soft hyphens and zero-width spaces are dropped.
  const clean=(s,f)=>[...String(s).normalize('NFC').replace(/[\u2010\u2011\u2212]/g,'-').replace(/[\u200b\u00ad]/g,'').replace(/\s/g,' ')].map(ch=>{const k=f.name+ch;if(!okc.has(k)){try{f.encodeText(ch);okc.set(k,true)}catch{okc.set(k,false)}}if(okc.get(k))return ch;lost.add(ch);return'?'}).join('');
  let page,y;const pages=[];
  const newPage=()=>{page=doc.addPage([PW,PH]);pages.push(page);y=PH-M};
  const need=h=>{if(y-h<M)newPage()};
  const atTop=()=>y>=PH-M-0.01;
  newPage();
  const runsOf=(s,lead)=>{const out=[];let rest=String(s||'');
    if(lead){const m=LEAD.exec(rest);if(m){out.push({t:m[0],f:'b'});rest=rest.slice(m[0].length)}}
    const re=/\*\*(.+?)\*\*|__(.+?)__/g;let i=0,m;
    while(m=re.exec(rest)){if(m.index>i)out.push({t:rest.slice(i,m.index),f:'r'});out.push(m[1]!==undefined?{t:m[1],f:'b'}:{t:m[2],f:'b',u:true});i=re.lastIndex}
    if(i<rest.length)out.push({t:rest.slice(i),f:'r'});return out};
  function layout(runs,size,width){
    const ws=[];for(const r of runs)for(const p of clean(r.t,F[r.f]).split(/(\s+)/))if(p)ws.push({...r,t:/^\s+$/.test(p)?' ':p,sp:/^\s+$/.test(p)});
    const W=w=>F[w.f].widthOfTextAtSize(w.t,size),lines=[];let cur=[],cw=0;
    const trim=()=>{while(cur.length&&cur[cur.length-1].sp)cw-=cur.pop().w};
    for(const w of ws){
      if(w.sp){if(cur.length){const x={...w,w:W(w)};cur.push(x);cw+=x.w}continue}
      let ww=W(w);
      if(cw+ww>width&&cur.length){trim();lines.push({items:cur,w:cw});cur=[];cw=0}
      let t=w.t;
      if(ww>width){
        // A word wider than the line is cut into line-sized pieces in one pass: each piece's width is built up
        // from single characters plus the kerning pdf-lib adds between neighbours.
        const f=F[w.f],ch=[...t],one=ch.map(c=>f.widthOfTextAtSize(c,size)),pieces=[];let s=0;
        while(s<ch.length){let k=s+1,acc=one[s];
          while(k<ch.length){const nx=acc+f.widthOfTextAtSize(ch[k-1]+ch[k],size)-one[k-1];if(nx>width)break;acc=nx;k++}
          pieces.push(ch.slice(s,k).join(''));s=k}
        t=pieces.pop();
        for(const a of pieces)lines.push({items:[{...w,t:a,w:f.widthOfTextAtSize(a,size)}],w:width});
        ww=f.widthOfTextAtSize(t,size);
      }
      cur.push({...w,t,w:ww});cw+=ww;
    }
    trim();if(cur.length)lines.push({items:cur,w:cw});return lines;
  }
  const drawLn=(pg,ln,x,base,size)=>{let cx=x;for(const it of ln.items){if(!it.sp){pg.drawText(it.t,{x:cx,y:base,size,font:F[it.f],color:it.c||INK});if(it.u)pg.drawLine({start:{x:cx,y:base-1.6},end:{x:cx+it.w,y:base-1.6},thickness:.6,color:it.c||INK})}cx+=it.w}};
  function para(runs,{size=12,lh=1.22,x=M,width=TW,align='left',keep=false}={}){
    const ls=layout(runs,size,width),L=size*lh;let first=null;
    if(keep)need(L*ls.length);
    for(const ln of ls){need(L);y-=L;const base=y+L*.27;drawLn(page,ln,align==='center'?x+(width-ln.w)/2:x,base,size);if(!first)first={pg:page,base}}
    return first;
  }
  const gap=h=>{if(!atTop())y-=h};
  const LINE='____________________';
  // header
  const H=16,hb=r=>d.hb?{...r,f:'b'}:r;
  for(const l of ['CAPITAL GOVERNMENT',...lines(d.title)])para(runsOf(l).map(hb),{size:H,lh:1.25,align:'center'});
  gap(10);
  for(const l of [`${d.numLabel||'ACT NO.'} ${d.num||'{DOCUMENT #}'}`,...lines(d.lead),`Effective Date: ${fmtDate(d.date)||'{DATE}'}`])para(runsOf(l).map(hb),{size:H,lh:1.25,align:'center'});
  gap(14);
  for(const p of lines(d.summary)){para(runsOf(p));gap(12)}
  // body: headings move to the next page together with any headings right after them and two lines of text
  const blocks=[];let blank=true;
  for(const raw of String(d.body||'').split('\n')){
    const t=raw.trim();let m;
    if(!t){if(!blank)blocks.push({k:'sp'});blank=true;continue}
    const after=blank;blank=false;
    if(m=/^##\s+(.*)$/.exec(t))blocks.push({k:'h3',after,rs:runsOf(m[1]).map(r=>({...r,f:'b',c:BLUE}))});
    else if(m=/^#\s+(.*)$/.exec(t))blocks.push({k:'h4',after,rs:runsOf(m[1]).map(r=>({...r,f:d.bold?'b':r.f,c:BLUE}))});
    else if(t==='#'||t==='##'){}
    else if(m=/^[-•●*]\s+(.*)$/.exec(t))blocks.push({k:'li',rs:runsOf(m[1],true)});
    else blocks.push({k:'p',rs:runsOf(t,true)});
  }
  const HS={h3:[16.8,14,6],h4:[15.6,12,2]};
  const hH=bk=>{const[sz,a,z]=HS[bk.k];return layout(bk.rs,sz,TW).length*sz*1.2+(bk.after?4:a)+z};
  // Each heading's height is worked out once. A run of headings taller than a page cannot move as one, so then
  // a heading keeps only with what follows it, and the look-ahead stops there: the work stays linear.
  const hh=new Map(),hOf1=j=>{if(!hh.has(j))hh.set(j,hH(blocks[j]));return hh.get(j)},ROOM=PH-2*M,TWO=12*1.22*2;
  blocks.forEach((bk,i)=>{
    if(bk.k==='sp')return gap(8.4);
    if(HS[bk.k]){
      let h=0;for(let j=i;j<blocks.length&&(HS[blocks[j].k]||blocks[j].k==='sp');j++){h+=HS[blocks[j].k]?hOf1(j):8.4;if(h+TWO>ROOM)break}
      if(h+TWO>ROOM)h=hOf1(i);
      need(h+TWO);const[sz,a,z]=HS[bk.k];gap(bk.after?4:a);para(bk.rs,{size:sz,lh:1.2});gap(z);return;
    }
    if(bk.k==='li'){const f=para(bk.rs,{x:M+29,width:TW-29});if(f)f.pg.drawText('•',{x:M+13,y:f.base,size:12,font:F.r,color:INK});return}
    para(bk.rs);
  });
  // signatures
  const L12=12*1.22;
  const rowsOf=s=>[...(s.cap?[runsOf(s.cap).map(r=>({...r,f:'b'}))]:[]),[{t:'Name: ',f:'r'},{t:s.name||LINE,f:'r'}],...(s.title?[[{t:'Title: ',f:'r'},{t:s.title,f:'r'}]]:[]),[{t:'Signature: ',f:'r'},{t:s.sig||LINE,f:s.sig?'i':'r'}],[{t:'Date: ',f:'r'},{t:fmtDate(s.sigDate)||LINE,f:'r'}]];
  const hOf=(rows,w)=>rows.reduce((a,r)=>a+layout(r,12,w).length*L12,0);
  const drawRows=(rows,x,w,top)=>{let yy=top;for(const r of rows)for(const ln of layout(r,12,w)){yy-=L12;drawLn(page,ln,x,yy+L12*.27,12)}};
  const sg=d.signers||[];
  if(sg.length){gap(17);
    if(sg.length===2){const cw=(TW-24)/2,a=rowsOf(sg[0]),b=rowsOf(sg[1]),h=Math.max(hOf(a,cw),hOf(b,cw));need(h);drawRows(a,M,cw,y);drawRows(b,M+cw+24,cw,y);y-=h}
    else sg.forEach((s,i)=>{const r=rowsOf(s),h=hOf(r,TW);if(i)gap(13);need(h);drawRows(r,M,TW,y);y-=h});
  }
  // notarial acknowledgment
  const n=d.notary||null,nb=d.nb||{};
  if(nb.on){
    const st=n?.state||nb.state,co=n?.county||nb.county,dt=n?.date?fmtDate(n.date):LINE;
    const rows=[[{t:'NOTARIAL ACKNOWLEDGMENT',f:'b'}],[{t:'State/Commonwealth of: ',f:'r'},{t:st||LINE,f:'r'}],[{t:'County/Jurisdiction of: ',f:'r'},{t:co||LINE,f:'r'}],
      [{t:`On this day of ${dt}, before me, the undersigned Notary Public, personally appeared the individuals named above, who acknowledged that they executed this instrument voluntarily and for the purposes stated herein.`,f:'r'}],
      [{t:'Notary Public: ',f:'r'},{t:n?.name||LINE,f:'r'}],[{t:'Date: ',f:'r'},{t:dt,f:'r'}]];
    gap(19);const h=hOf(rows,TW);need(h);drawRows(rows,M,TW,y);y-=h;
  }
  // seals
  const seal=(cx,cy,R,ring,mid,color)=>{
    page.drawCircle({x:cx,y:cy,size:R,borderColor:color,borderWidth:1.8});
    page.drawCircle({x:cx,y:cy,size:R*.61,borderColor:color,borderWidth:.9});
    const fs=R*.16,rr=R-fs*1.05,ch=[...clean(ring,F.b)],adv=ch.map(c=>F.b.widthOfTextAtSize(c,fs)+fs*.06),k=2*Math.PI*rr/adv.reduce((a,b)=>a+b,0);
    // Sine and cosine can differ in the last bit between browsers, so they are rounded before use and the
    // text matrix is written directly: every browser then makes the same bytes.
    const r6=v=>Math.round(v*1e6)/1e6;
    page.setFont(F.b);const key=page.getFont()[1];
    let th=Math.PI;
    ch.forEach((c,i)=>{const a=adv[i]*k/rr,tm=th-a/2,rot=tm-Math.PI/2,cw=F.b.widthOfTextAtSize(c,fs);
      const ct=r6(Math.cos(tm)),st=r6(Math.sin(tm)),cr=r6(Math.cos(rot)),sr=r6(Math.sin(rot));
      page.pushOperators(pushGraphicsState(),beginText(),setFillingColor(color),setFontAndSize(key,fs),setTextMatrix(cr,sr,-sr,cr,cx+rr*ct-cr*cw/2,cy+rr*st-sr*cw/2),showText(F.b.encodeText(c)),endText(),popGraphicsState());th-=a});
    const ms=R*.21,mw=F.b.widthOfTextAtSize(mid,ms);page.drawText(mid,{x:cx-mw/2,y:cy+R*.05,size:ms,font:F.b,color});
    const s=R/57;page.drawSvgPath('M60 63l3 6.4 7 .7-5.3 4.6 1.6 6.9L60 78l-6.3 3.6 1.6-6.9-5.3-4.6 7-.7z',{x:cx-60*s,y:cy+60*s,scale:s,color});
  };
  const seals=[];if(d.status==='sealed'&&d.seal)seals.push(['CAPITAL GOVERNMENT · OFFICIAL RECORD ·','SEALED',RED]);if(n?.name)seals.push(['NOTARY PUBLIC · CAPITAL GOVERNMENT ·','NOTARY',NAVY]);
  if(seals.length){const R=40;gap(18);need(2*R+4);const cy=y-R-2;seals.reverse().forEach(([r,m,c],i)=>seal(PW-M-R-i*(2*R+16),cy,R,r,m,c));y=cy-R}
  doc.setTitle(`${d.num?d.num+' ':''}${dispName(d)}`);doc.setAuthor('Capital Government');doc.setSubject(d.kind||'');doc.setCreator('Capital Government Records');doc.setProducer('Capital Government Records');
  const when=new Date(d.seal?.at||d.created||0);doc.setCreationDate(when);doc.setModificationDate(when);
  return{bytes:await doc.save({useObjectStreams:false}),pages:pages.length,lost:[...lost]};
}

// The renderer's revision. The Worker stores only A4 PDFs made by this revision, so a page opened before a release
// that changed the layout cannot store different bytes under the same key.
export const A4REV=3;
// Everything the A4 PDF is drawn from. The Worker stores its SHA-256 with each saved A4 PDF, so the page can
// tell whether a stored A4 PDF should match the record now, and if so re-make it and compare the bytes.
export const a4Key=d=>JSON.stringify(['a4/1',d.kind||'',d.name||'',d.title||'',d.numLabel||'',d.num||'',d.lead||'',d.date||'',d.summary||'',d.body||'',!!d.bold,!!d.hb,
  (d.signers||[]).map(s=>[s.cap||'',s.name||'',s.title||'',s.sig||'',s.sigDate||'']),[!!d.nb?.on,d.nb?.state||'',d.nb?.county||''],
  d.notary?.name?[d.notary.name,d.notary.date||'',d.notary.state||'',d.notary.county||'']:null,d.status==='sealed'&&!!d.seal,d.seal?.at||d.created||0]);
