window.FileWorkshop = function (root, load, reader, esc, toast, withCode) {
  if (root.dataset.ready) return root.resumeWorkshop();
  root.dataset.ready = '1';
  var files = [], urls = [], mode, append, busy, archive, book, page;
  var tools = {
    word:['Word ↔ PDF','文档转换','.doc,.docx,.pdf','转换文档'],
    pdf:['PDF 整理','阅读、合并与提取','.pdf','生成 PDF'],
    photos:['图片转 PDF','多图排序成册','image/*','生成 PDF'],
    image:['图片转换','格式、尺寸与质量','image/*','转换并预览'],
    unzip:['解压文件','浏览 ZIP 目录','.zip','提取所选文件'],
    pack:['打包 ZIP','多文件压缩','','生成 ZIP']
  };
  var docType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  function el(id) { return root.querySelector('#wf-'+id); }
  function button(action,label,main) {
    return '<button type="button" data-wf="'+action+'" class="'+(main?'primary':'')+'">'+label+'</button>';
  }
  function size(n) { return n<1024 ? n+' B' : n<1048576 ? Math.ceil(n/1024)+' KB' : (n/1048576).toFixed(2)+' MB'; }
  function file(data,name,type) { return new File([data],name,{type:type||'application/octet-stream'}); }
  function link(f) { var url=URL.createObjectURL(f); urls.push(url); return url; }
  function clear() { urls.forEach(function(u){URL.revokeObjectURL(u);}); urls=[]; }
  function zip() { return load('/assets/jszip.min.js','JSZip','ZIP'); }
  function pdf() { return load('/assets/pdf-lib.min.js','PDFLib','PDF 编辑器'); }
  function series(list,fn) {
    var out=[];
    return list.reduce(function(p,f,i){
      return p.then(function(){return fn(f,i);}).then(function(x){out.push(x);});
    },Promise.resolve()).then(function(){return out;});
  }
  var retryAction;
  function clearFailure() {
    retryAction=null;
    var box=el('failure');
    if(box)box.hidden=true;
  }
  function run(fn) {
    if(busy)return;
    clearFailure();
    busy=true;
    root.setAttribute('aria-busy','true');
    var task;
    try {task=fn();} catch(error){task=Promise.reject(error);}
    Promise.resolve(task).catch(function(error){
      if(error.name==='AbortError')return;
      retryAction=fn;
      var box=el('failure');
      var message=error.message||'处理失败，请检查文件';
      if(!box)return toast(message);
      box.querySelector('p').textContent=message+'。已保留当前文件和设置。';
      box.hidden=false;
      box.scrollIntoView({block:'nearest'});
    }).finally(function(){
      busy=false;
      root.removeAttribute('aria-busy');
    });
  }
  // Keep file objects in memory only. WebView and browser Back share one history entry.
  var parents=[], moving=false, readingFile;
  function armed(){return history.state && history.state.wfTool;}
  root.resumeWorkshop=function(){
    if(!mode || armed() || root.closest('[hidden]'))return;
    try {history.pushState({guijiRoute:{name:'workshop',tab:'workshop'},wfTool:true},'','#guiji-workshop');}
    catch(e){ /* in-page swipe still works without History API */ }
  };
  function enter(next,list){
    var settings=[];
    root.querySelectorAll('select,input:not([type=file])').forEach(function(x){
      settings.push([x.value,x.checked]);
    });
    parents.push({mode:mode,files:files.slice(),reading:book?readingFile:null,page:page,selected:selected,settings:settings,y:window.scrollY});
    show(next,list && list.slice());
    root.resumeWorkshop();
  }
  function previous(){
    if(busy){toast('正在处理，请稍后返回');return;}
    if(parents.length===1 && files.length && !confirm('返回文件工坊会清除当前选择，继续吗？'))return;
    var prev=parents.pop();
    show(prev.mode,prev.files);
    if(mode==='image' && prev.selected && files[prev.selected]){
      selected=prev.selected;
      draw();
    }
    function restore(){
      root.querySelectorAll('select,input:not([type=file])').forEach(function(x,i){
        var pair=prev.settings[i];
        if(pair){x.value=pair[0];x.checked=pair[1];}
      });
      if(mode==='image' && files.length)preview();
      window.scrollTo(0,prev.y);
    }
    if(mode==='unzip' && files.length)run(function(){return inspect().then(restore);});
    else if(mode==='pdf' && prev.reading && files.indexOf(prev.reading)>=0){
      run(function(){return read(prev.reading,prev.page).then(restore);});
    }else restore();
  }
  root.onWorkshopPop=function(state){
    if(state && state.wfTool){
      moving=false;
      if(!mode)history.replaceState({guijiRoute:state.guijiRoute},'',location.pathname+location.search);
      return !!mode;
    }
    if(!mode || !state || !state.guijiRoute || state.guijiRoute.name!=='workshop')return false;
    moving=false;
    previous();
    if(mode){moving=true;history.forward();}
    return true;
  };
  root.workshopBack=function(){
    if(!mode || moving)return;
    if(!armed())return previous();
    moving=true;
    history.back();
  };
  function show(next,list) {
    stopPreview();
    selected=0;
    clear();
    if(book) book.destroy();
    book=null;
    archive=null;
    files=list||[];
    root.dataset.pendingFiles=files.length?'yes':'no';
    mode=next;
    var t=mode==='video'?['视频压缩','','video/*','开始压缩']:tools[mode];
    var html='<h1>文件工坊</h1>';
    if(!mode){
      html+='<div class="wf-grid">';
      Object.keys(tools).forEach(function(k,i){
        html+=button(k,'<b>'+['W','PDF','▧','◩','ZIP','＋'][i]+'</b><strong>'+tools[k][0]+'</strong><small>'+tools[k][1]+'</small>');
      });
      root.innerHTML=html+'</div>';
      return;
    }
    html=button('home',parents.length>1?'‹ 返回上一级':'‹ 文件工坊')+'<h2>'+(t?t[0]:'处理结果')+'</h2>';
    if(t){
      html+='<input hidden id="wf-input" type="file" accept="'+t[2]+'" '+(/word|unzip|video/.test(mode)?'':'multiple')+'>'+button('pick',files.length?'重新选择':'＋ 选择文件',!files.length);
      if(files.length && !/word|unzip|video|image/.test(mode))html+=button('append','＋ 继续添加');
      if(mode==='word')html+='<p>本机将 DOCX 渲染为图片版 PDF，或把 PDF 文字提取到可编辑 DOCX。复杂排版可能变化。</p><label hidden id="wf-service"><input id="wf-remote" type="checkbox"> 上传至自托管服务，优先还原排版</label><small id="wf-status"></small>';
      if(mode==='image'){
        if(files.length)html+=editor();
        html+='<div id="wf-related">'+button('filepack','文件压缩')+button('video','视频压缩')+button('collect','图片收集 ＋')+'</div>';
      }
      if(mode==='video')html+='<label>目标视频码率<select id="wf-rate"><option value="800000">省空间 · 0.8 Mbps</option><option selected value="1800000">均衡 · 1.8 Mbps</option><option value="3500000">清晰 · 3.5 Mbps</option></select></label><small>按播放时长在本机转为 WebM，处理期间请保持亮屏。小文件可能变大。</small><div id="wf-progress"></div>';
    }
    root.innerHTML=html+'<div id="wf-list"></div><div id="wf-actions"></div><div id="wf-failure" hidden role="alert"><p></p>'+button('retry','重试')+'</div>';
    draw();
    if(mode==='word' && files.length){
      var source=files[0];
      var status=el('status');
      status.textContent='本机处理';
      fetch(withCode('/api/workshop/status')).then(function(r){return r.json();}).then(function(info){
        if(!status.isConnected)return;
        var available=/\.pdf$/i.test(source.name)?info.pdf:info.office;
        if(!available)return;
        el('service').hidden=false;
        el('remote').checked=true;
        status.textContent='取消勾选可使用本机转换';
      }).catch(function(){status.textContent='本机处理';});
    }
    window.scrollTo(0,0);
  }
  function draw(){
    clear();
    el('list').innerHTML=files.map(function(f,i){
      var result=mode==='result';
      var thumb=/^image\//.test(f.type)?'<img src="'+link(f)+'" alt="">':'';
      var row=thumb+'<span>'+esc(f.name)+'<small>'+size(f.size)+'</small></span>';
      if(mode==='image' && files.length>1)row+=button('preview'+i,i===selected?'当前':'查看');
      if(result && f.stats)row='<div class="wf-report">'+row+'<small>'+esc(f.stats)+'</small></div>';
      if(result) row+=button('save'+i,'保存')+button('share'+i,'分享');
      else {
        if(mode==='pdf') row+=button('read'+i,'阅读');
        if(files.length>1)row+=(i?button('up'+i,'↑'):'')+(i+1<files.length?button('down'+i,'↓'):'')+button('remove'+i,'×');
      }
      return '<div class="wf-row">'+row+'</div>';
    }).join('');
    var actions='';
    if(files.length && mode==='result'){
      actions='<h3>继续处理</h3>';
      if(files.every(function(f){return /^image\//.test(f.type);}))actions+=button('photos','排序生成 PDF',true)+button('image','转换图片');
      if(files.every(function(f){return /\.pdf$/i.test(f.name);}))actions+=button('pdf','阅读与整理 PDF');
      if(files.length===1 && /\.(docx?|pdf)$/i.test(files[0].name))actions+=button('word','Word ↔ PDF');
      if(files.length===1 && /\.zip$/i.test(files[0].name))actions+=button('unzip','预览 ZIP');
      actions+=button('pack','打包 ZIP');
    }else if(files.length){
      if(mode==='pdf')actions+='<label>合并后的页码与顺序<input id="wf-pages" placeholder="留空全部，例如 3,1-2,5"></label><div id="wf-view"></div>';
      if(mode==='unzip')actions+='<div id="wf-entries"></div>';
      actions+=button('go',mode==='image'?'开始转换 · '+files.length+' 张':mode==='video'?'开始压缩':tools[mode][3],true);
    }
    el('actions').innerHTML=actions;
    if(mode==='image' && files.length){
      selected=Math.min(selected,files.length-1);
      el('list').hidden=files.length===1;
      el('rename').value=names.get(files[selected])||baseName(files[selected]);
      preview();
    }
  }
  function baseName(f){
    var dot=f.name.lastIndexOf('.');
    return dot>0?f.name.slice(0,dot):f.name;
  }
  var selected=0, names=new WeakMap(), timer, revision=0, readyImage, originalURL, convertedURL;
  function editor(){
    return '<div id="wf-editor"><div class="wf-stage"><img id="wf-large" alt="图片预览">'+
      '<div id="wf-stats" aria-live="polite"></div></div>'+
      '<div class="wf-shortcuts">'+button('original','查看原图')+button('quicksave','保存')+button('quickshare','分享')+'</div>'+
      '<label class="wf-slider">压缩质量<input id="wf-quality" type="range" min="1" max="100" value="88"><output id="wf-q"></output></label>'+
      '<label class="wf-slider">尺寸比例<input id="wf-scale" type="range" min="1" max="100" value="100"><output id="wf-percent"></output></label>'+
      '<div class="wf-settings"><label>输出格式<select id="wf-format"><option value="jpeg">JPG</option><option value="png">PNG</option><option value="webp">WebP</option></select></label>'+
      '<label>最长边上限 · px<input type="number" id="wf-width" min="1" max="8192" placeholder="原尺寸"></label>'+
      '<label>更换底色<select id="wf-bg"><option value="">保留原图</option><option value="#ffffff">白色</option><option value="#3478db">蓝色</option><option value="#d32f2f">红色</option><option value="custom">自定义</option></select></label>'+
      '<label>图片命名<input id="wf-rename" maxlength="110" placeholder="沿用原名"></label></div>'+
      '<input id="wf-color" type="color" value="#ffffff" aria-label="自定义底色" hidden>'+
      '<small id="wf-note"></small></div>';
  }
  function stopPreview(){
    clearTimeout(timer);
    revision++;
    readyImage=null;
    if(originalURL)URL.revokeObjectURL(originalURL);
    if(convertedURL)URL.revokeObjectURL(convertedURL);
  }
  function imageSettings(){
    if(!el('width').checkValidity())throw Error('最长边应为 1 至 8192');
    return {format:el('format').value,width:Number(el('width').value),quality:el('quality').value/100,
      scale:el('scale').value/100,bg:el('bg').value==='custom'?el('color').value:el('bg').value};
  }
  function convertImage(f,opt){
    return raster(f,opt.format,opt.width,opt.quality,opt);
  }
  function preview(){
    stopPreview();
    var token=revision;
    var f=files[selected];
    var png=el('format').value==='png';
    el('quality').disabled=png;
    el('q').textContent=png?'无损':el('quality').value;
    el('percent').textContent=el('scale').value+'%';
    el('color').hidden=el('bg').value!=='custom';
    el('note').textContent=el('bg').value?'替换透明区域和左上角连通的纯色背景，保存前请检查预览。':'等比缩放 · JPG 的透明区域将填充白色';
    root.querySelector('[data-wf=original]').textContent='查看原图';
    originalURL=URL.createObjectURL(f);
    if(!el('large').getAttribute('src') || el('large').dataset.file!==String(selected)){
      el('large').src=originalURL;
      el('large').dataset.file=String(selected);
    }
    el('stats').textContent='正在计算…';
    timer=setTimeout(function(){
      Promise.resolve().then(function(){return convertImage(f,imageSettings());}).then(function(pic){
        if(token!==revision)return;
        readyImage=pic;
        convertedURL=URL.createObjectURL(pic);
        el('large').src=convertedURL;
        el('stats').innerHTML='<span>转换前<br>'+esc(pic.before).replace(' · ','<br>')+' px</span><span>转换后<br>'+esc(pic.after).replace(' · ','<br>')+' px</span><strong>'+esc(pic.name)+' · '+pic.change+'</strong>';
      }).catch(function(e){if(token===revision)el('stats').textContent=e.message;});
    },180);
  }
  root.oninput=function(e){
    if(!e.target.closest('#wf-editor'))return;
    if(e.target===el('rename'))names.set(files[selected],e.target.value.trim().replace(/[\\/:*?"<>|]/g,'_'));
    preview();
  };
  function replaceBackground(ctx,c,color){
    var image=ctx.getImageData(0,0,c.width,c.height), pixels=image.data;
    var r=pixels[0],g=pixels[1],b=pixels[2],solid=pixels[3]>245;
    if(solid){
      var stack=[0], w=c.width, h=c.height;
      function matches(index){
        var i=index*4;
        return pixels[i+3]>0 && Math.abs(pixels[i]-r)+Math.abs(pixels[i+1]-g)+Math.abs(pixels[i+2]-b)<48;
      }
      while(stack.length){
        var pos=stack.pop();
        if(!matches(pos))continue;
        while(pos%w && matches(pos-1))pos--;
        var end=pos-pos%w+w, above=false, below=false;
        for(;pos<end && matches(pos);pos++){
          pixels[pos*4+3]=0;
          var up=pos>=w && matches(pos-w);
          var down=pos<w*(h-1) && matches(pos+w);
          if(up && !above)stack.push(pos-w);
          if(down && !below)stack.push(pos+w);
          above=up;
          below=down;
        }
      }
    }
    ctx.putImageData(image,0,0);
    ctx.globalCompositeOperation='destination-over';
    ctx.fillStyle=color;
    ctx.fillRect(0,0,c.width,c.height);
  }
  function raster(f,format,width,quality,opt){
    return new Promise(function(resolve,reject){
      var img=new Image();
      img.onerror=function(){URL.revokeObjectURL(img.src);reject(Error('无法读取图片 '+f.name));};
      img.onload=function(){
        URL.revokeObjectURL(img.src);
        try{
          var scale=Math.min(opt?opt.scale:1,(width||Infinity)/Math.max(img.width,img.height));
          var c=document.createElement('canvas');
          c.width=Math.max(1,Math.round(img.width*scale));
          c.height=Math.max(1,Math.round(img.height*scale));
          if(c.width*c.height>24000000)throw Error('图片太大，请缩小最长边');
          var ctx=c.getContext('2d');
          if(format==='jpeg' && !(opt && opt.bg)){ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);}
          ctx.drawImage(img,0,0,c.width,c.height);
          if(opt && opt.bg)replaceBackground(ctx,c,opt.bg);
          c.toBlob(function(blob){
            if(!blob||blob.type!=='image/'+format)return reject(Error('设备不支持该格式'));
            var name=(opt && names.get(f))||baseName(f);
            var ext=format==='jpeg'?'jpg':format;
            if(f.type===blob.type && /\.(jpg|jpeg|png|webp)$/i.test(f.name))ext=f.name.split('.').pop();
            var pic=file(blob,name+'.'+ext,blob.type);
            pic.before=(f.type.split('/')[1]||'图片').toUpperCase()+' '+size(f.size)+' · '+img.naturalWidth+' × '+img.naturalHeight;
            pic.after=ext.toUpperCase()+' '+size(pic.size)+' · '+c.width+' × '+c.height;
            pic.change=(pic.size>f.size?'增大 ':'节省 ')+Math.abs((pic.size/f.size-1)*100).toFixed(1)+'%';
            pic.stats=pic.before+' → '+pic.after+' · '+pic.change;
            resolve(pic);
          },'image/'+format,quality);
        }catch(e){reject(e);}
      };
      img.src=URL.createObjectURL(f);
    });
  }
  function pages(count){
    var text=el('pages').value.trim();
    if(!text)return Array.from({length:count},function(_,i){return i;});
    var out=[];
    text.split(/[,，]/).forEach(function(part){
      var m=part.trim().match(/^(\d+)(?:-(\d+))?$/);
      if(!m||+m[1]<1||+(m[2]||m[1])>count||+(m[2]||m[1])<+m[1])throw Error('请输入 1 至 '+count+' 的页码');
      for(var i=+m[1];i<=+(m[2]||m[1]);i++){
        if(out.length>=1000)throw Error('单次最多 1000 页');
        out.push(i-1);
      }
    });
    return out;
  }
  function makePdf(){
    return pdf().then(function(lib){
      return lib.PDFDocument.create().then(function(dest){
        return series(files,function(f){
          if(mode==='photos')return raster(f,'jpeg',3000,.92).then(function(pic){return pic.arrayBuffer();}).then(function(data){return dest.embedJpg(data);}).then(function(img){
            var dims=img.scale(595/img.width);
            dest.addPage([dims.width,dims.height]).drawImage(img,dims);
          });
          return f.arrayBuffer().then(function(data){return lib.PDFDocument.load(data);}).then(function(src){
            return dest.copyPages(src,src.getPageIndices());
          }).then(function(copies){copies.forEach(function(p){dest.addPage(p);});});
        }).then(function(){
          if(mode==='photos')return dest.save();
          return lib.PDFDocument.create().then(function(finalPdf){
            return finalPdf.copyPages(dest,pages(dest.getPageCount())).then(function(selected){
              selected.forEach(function(p){finalPdf.addPage(p);});
              return finalPdf.save();
            });
          });
        });
      });
    }).then(function(bytes){return [file(bytes,baseName(files[0])+'.pdf','application/pdf')];});
  }
  function display(n){
    if(n<1||n>book.numPages)return;
    page=n;
    el('view').innerHTML=button('prev','上一页')+' '+n+' / '+book.numPages+' '+button('next','下一页')+'<canvas></canvas>';
    return book.getPage(n).then(function(p){
      var canvas=el('view').querySelector('canvas');
      var v=p.getViewport({scale:Math.min(2,1800/Math.max.apply(null,p.view.slice(2)))});
      canvas.width=v.width;canvas.height=v.height;
      return p.render({canvasContext:canvas.getContext('2d'),viewport:v}).promise;
    });
  }
  function read(f,n){
    if(book)book.destroy();
    return Promise.all([reader(),f.arrayBuffer()]).then(function(x){return x[0].getDocument({data:x[1]}).promise;})
      .then(function(doc){book=doc;readingFile=f;return display(n||1);});
  }
  function inspect(){
    return zip().then(function(Z){return Z.loadAsync(files[0]);}).then(function(z){
      archive=Object.keys(z.files).map(function(k){return z.files[k];}).filter(function(e){return !e.dir;});
      if(!archive.length||archive.length>2000)throw Error('压缩包为空或超过 2000 项');
      el('entries').innerHTML=button('all','全选 / 取消')+archive.map(function(e,i){
        return '<label class="wf-row"><input type="checkbox" value="'+i+'">'+esc(e.name)+'</label>';
      }).join('');
    });
  }
  function extract(){
    if(!archive)throw Error('请先重试读取 ZIP 目录');
    var entries=Array.from(el('entries').querySelectorAll(':checked')).map(function(b){return archive[b.value];});
    if(!entries.length)throw Error('请勾选文件');
    var used=0;
    return series(entries,function(e){
      var name=e.name.split('/').pop();
      var ext=name.split('.').pop().toLowerCase();
      var types={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',pdf:'application/pdf',docx:docType};
      return new Promise(function(resolve,reject){
        var chunks=[];
        e.internalStream('uint8array').on('data',function(chunk){
          used+=chunk.length;
          if(used>48*1024*1024){this.pause();reject(Error('解压总量超出 48 MB'));return;}
          chunks.push(chunk);
        }).on('error',reject).on('end',function(){resolve(new File(chunks,name,{type:types[ext]||'application/octet-stream'}));}).resume();
      });
    });
  }
  function localWord(f){
    var basename=baseName(f);
    if(/\.pdf$/i.test(f.name)){
      return Promise.all([reader(),zip(),f.arrayBuffer()]).then(function(x){
        return x[0].getDocument({data:x[2]}).promise.then(function(doc){
          var z=new x[1]();
          return series(Array.from({length:doc.numPages}),function(_,i){
            return doc.getPage(i+1).then(function(p){return p.getTextContent();}).then(function(content){
              var lines=[],y;
              content.items.forEach(function(item){
                if(y===undefined||Math.abs(y-item.transform[5])>3)lines.push('');
                lines[lines.length-1]+=item.str;
                y=item.hasEOL?undefined:item.transform[5];
              });
              if(!lines.join('').trim())throw Error('第 '+(i+1)+' 页没有文字层，请先进行 OCR 或提取文字页');
              return lines.map(function(line){
                return '<w:p><w:r><w:t xml:space="preserve">'+esc(line.replace(/[\x00-\x08\x0b-\x1f]/g,''))+'</w:t></w:r></w:p>';
              }).join('');
            });
          }).then(function(parts){
            z.file('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
            z.file('_rels/.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
            z.file('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'+parts.join('<w:p><w:r><w:br w:type="page"/></w:r></w:p>')+'</w:body></w:document>');
            return z.generateAsync({type:'blob'});
          }).finally(function(){doc.destroy();});
        });
      }).then(function(data){return [file(data,basename+'.docx',docType)];});
    }
    if(!/\.docx$/i.test(f.name))throw Error('旧版 DOC 需要启用服务转换');
    return zip().then(function(){
      return Promise.all([load('/assets/docx-preview.min.js','docx','Word 排版'),load('/assets/html2canvas.min.js','html2canvas','页面渲染'),pdf()]);
    }).then(function(x){
      var host=document.createElement('div');
      host.style.cssText='position:absolute;left:-12000px;top:0;width:1000px;background:white;color:black';
      document.body.appendChild(host);
      return x[0].renderAsync(f,host,null,{useBase64URL:true,renderAltChunks:false,ignoreLastRenderedPageBreak:false}).then(function(){
        var sections=Array.from(host.querySelectorAll('section.docx'));
        if(!sections.length)throw Error('未找到可转换页面');
        return x[2].PDFDocument.create().then(function(dest){
          return series(sections,function(section){
            if(section.offsetHeight>12000)throw Error('文档过长，请使用服务转换');
            return x[1](section,{scale:1.5,logging:false,backgroundColor:'#fff'}).then(function(canvas){
              var step=Math.round(canvas.width*1.414);
              var slice=document.createElement('canvas');
              slice.width=canvas.width;
              return series(Array.from({length:Math.ceil(canvas.height/step)}),function(_,i){
                slice.height=Math.min(step,canvas.height-i*step);
                slice.getContext('2d').drawImage(canvas,0,-i*step);
                return dest.embedJpg(slice.toDataURL('image/jpeg',.94)).then(function(pic){
                  var dim=pic.scale(595/slice.width);
                  dest.addPage([595,842]).drawImage(pic,{x:0,y:842-dim.height,width:595,height:dim.height});
                });
              });
            });
          }).then(function(){return dest.save();});
        });
      }).finally(function(){host.remove();});
    }).then(function(bytes){return [file(bytes,basename+'.pdf','application/pdf')];});
  }
  function word(f){
    if(!el('remote').checked)return localWord(f);
    if(!window.confirm('将文件上传至已配置的转换服务以还原排版，是否继续？'))throw new DOMException('取消','AbortError');
    var ext=f.name.split('.').pop().toLowerCase();
    if(!/^(docx?|pdf)$/.test(ext))throw Error('请选择 Word 或 PDF');
    return fetch(withCode('/api/workshop?ext='+ext),{method:'POST',body:f}).then(function(res){
      if(!res.ok)throw Error(res.status===503?'转换服务尚未部署，请使用本机转换':'服务转换失败，请检查文件内容');
      return res.blob();
    }).then(function(blob){
      var reverse=ext==='pdf';
      return [file(blob,baseName(f)+(reverse?'.docx':'.pdf'),reverse?docType:'application/pdf')];
    });
  }
  function videoFile(f){
    return new Promise(function(resolve,reject){
      var v=document.createElement('video');
      var mime='video/webm';
      if(!v.captureStream || !window.MediaRecorder || !MediaRecorder.isTypeSupported(mime)){
        reject(Error('当前内核不支持视频录制，请使用 Chrome 打开'));
        return;
      }
      var recorder, stream, chunks=[], finished=false;
      var progress=el('progress');
      function finish(err){
        if(finished)return;
        finished=true;
        v.pause();
        if(stream)stream.getTracks().forEach(function(track){track.stop();});
        v.removeAttribute('src');
        progress.textContent='';
        if(err)return reject(err);
        if(!chunks.length)return reject(Error('视频编码失败'));
        var result=new File(chunks,baseName(f)+'.webm',{type:mime});
        result.stats=size(f.size)+' → '+size(result.size)+' · '+(result.size>=f.size?'建议保留原视频':'节省 '+((1-result.size/f.size)*100).toFixed(1)+'%');
        resolve([result]);
      }
      function fail(){finish(Error('当前设备无法处理该视频'));}
      v.muted=true;
      v.playsInline=true;
      v.onerror=fail;
      v.onloadeddata=function(){
        try{
          stream=v.captureStream();
          if(!stream.getVideoTracks().length)return fail();
          var sourceRate=f.size*8/v.duration;
          var target=Math.min(Number(el('rate').value),Math.max(64000,sourceRate*.55));
          recorder=new MediaRecorder(stream,{mimeType:mime,videoBitsPerSecond:Math.round(target),audioBitsPerSecond:64000});
          recorder.onerror=fail;
          recorder.ondataavailable=function(e){if(e.data.size)chunks.push(e.data);};
          recorder.onstop=function(){finish();};
          v.onended=function(){if(recorder.state==='recording')recorder.stop();};
          v.ontimeupdate=function(){if(finished)return;progress.firstChild.textContent='已处理 '+Math.round(100*v.currentTime/v.duration)+'% ';};
          progress.innerHTML='<span>准备中</span><button type="button">取消</button>';
          progress.lastChild.onclick=function(){finish(new DOMException('取消','AbortError'));};
          recorder.start(1000);
          v.play().catch(fail);
        }catch(e){fail();}
      };
      v.src=link(f);
    });
  }
  function process(){
    if(mode==='video')return videoFile(files[0]);
    if(mode==='pdf'||mode==='photos')return makePdf();
    if(mode==='word')return word(files[0]);
    if(mode==='unzip')return extract();
    if(mode==='pack')return zip().then(function(Z){
      var z=new Z();
      files.forEach(function(f,i){
        var name=f.name;
        while(z.file(name))name=(i+1)+'-'+name;
        z.file(name,f);
      });
      return z.generateAsync({type:'blob',compression:'DEFLATE'});
    }).then(function(blob){return [file(blob,baseName(files[0])+'.zip','application/zip')];});
    var settings=imageSettings();
    var batch=files.slice();
    return series(batch,function(f){return convertImage(f,settings);});
  }
  function output(f,share){
    if(window.GuijiApp && window.GuijiApp.exportWorkshop){
      return new Promise(function(resolve,reject){
        var r=new FileReader();
        r.onerror=function(){reject(Error('读取失败'));};
        r.onload=function(){
          try{
            if(!window.GuijiApp.exportWorkshop([f.name.replace(/[\r\n]/g,'_'),f.type,share?'share':'save',r.result.split(',')[1]].join('\n')))throw Error('系统导出失败');
            resolve();
          }catch(e){reject(e);}
        };
        r.readAsDataURL(f);
      });
    }
    if(share){
      if(navigator.canShare && navigator.canShare({files:[f]}))return navigator.share({files:[f]});
      throw Error('当前浏览器无法直接分享文件，请先点保存，再从系统文件应用分享');
    }
    var a=document.createElement('a');
    var url=URL.createObjectURL(f);
    a.download=f.name;
    a.href=url;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function(){URL.revokeObjectURL(url);},60000);
  }
  root.onchange=function(e){
    if(e.target!==el('input') || busy)return;
    var list=Array.from(e.target.files);
    if(!list.length)return;
    var appendSelection=append;
    if(appendSelection)list=files.concat(list);
    append=false;
    if(list.reduce(function(n,f){return n+f.size;},0)>48*1024*1024)return toast('单次最多 48 MB');
    var previous=[];
    if(appendSelection && mode==='image'){
      ['format','width','quality','scale','bg','color'].forEach(function(id){
        if(el(id))previous.push([id,el(id).value]);
      });
    }
    show(mode,list);
    if(previous.length){
      previous.forEach(function(setting){el(setting[0]).value=setting[1];});
      preview();
    }
    if(mode==='unzip')run(inspect);
    if(mode==='pdf')run(function(){return read(files[0]);});
  };
  root.onclick=function(e){
    var btn=e.target.closest('[data-wf]');
    if(!btn||busy)return;
    var key=btn.dataset.wf;
    if(key==='retry' && retryAction)return run(retryAction);
    if(key==='video')return enter('video');
    if(key==='filepack')return enter('pack',files);
    if(key==='collect')key='append';
    if(key==='pick'||key==='append'){
      append=key==='append';
      el('input').value='';
      return el('input').click();
    }
    if(key==='quickshare'||key==='quicksave'){
      if(!readyImage)return toast('请等待预览完成');
      return run(function(){return output(readyImage,key==='quickshare');});
    }
    if(key==='original'){
      if(!readyImage)return;
      var original=btn.textContent==='查看原图';
      el('large').src=original?originalURL:convertedURL;
      btn.textContent=original?'查看效果':'查看原图';
      return;
    }
    if(key==='home')return root.workshopBack();
    if(tools[key]){
      enter(key,files);
      if(key==="unzip" && files.length)run(inspect);
      return;
    }
    var i=parseInt(key.replace(/\D/g,''),10);
    run(function(){
      if(/^preview/.test(key)){
        selected=i;
        draw();
        el('large').scrollIntoView({block:'center'});
        return;
      }
      if(key==='go')return process().then(function(result){enter('result',result);});
      if(key==='all'){
        var check=!!el('entries').querySelector(':not(:checked)[type=checkbox]');
        el('entries').querySelectorAll('input').forEach(function(box){box.checked=check;});
        return;
      }
      if(key==='next'||key==='prev')return display(page+(key==='next'?1:-1));
      if(/^read/.test(key))return read(files[i]);
      if(/^(save|share)/.test(key))return output(files[i],/^share/.test(key));
      if(/^remove/.test(key))files.splice(i,1);
      else files.splice(i+(/^up/.test(key)?-1:1),0,files.splice(i,1)[0]);
      root.dataset.pendingFiles=files.length?'yes':'no';
      draw();
    });
  };
  show();
};

