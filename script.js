(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const RESPONSE_URL = 'https://script.google.com/macros/s/AKfycbzLavKDTGVXaTKuSpT66OYdDX6bm8pPnpK8Sz6wk-P6LJHGwzFsIpxiNWYyafhL0vgA/exec';
  const TEST_MODE = new URLSearchParams(location.search).get('test') === '1';
  const DISCUSSION_KEY = 'moonDiscussionIdentity';

  const ENDING_URLS = {
    published: 'text/published-ending.html',
    alternative: 'text/alternative-ending.html'
  };

  const state = {
    mode: null,
    bookCode: null,
    readBefore: null,
    recognise: null,
    knowDifference: null,
    blindness: null,
    readAhead: null,
    order: [],
    firstRatings: {},
    secondRatings: {},
    comparison: {},
    postReveal: {},
    readerIndex: 0
  };

  let novelSections = [];
  let endingCache = {};
  let surveyKey;
  let discussionIdentity = storedIdentity();
  let restartMode;
  let saving = false;
  let nameRequestKey;
  let pendingComparison;
  let pendingPostReveal;
  let pendingComment;
  let resultsRequest = 0;
  let readerRequest = 0;
  let paused = null;

  const header = $('header');
  const setHeaderSize = () => document.documentElement.style.setProperty('--header-size', header.offsetHeight+'px');
  setHeaderSize();
  if (window.ResizeObserver) new ResizeObserver(setHeaderSize).observe(header);

  function saveState(){
    if (TEST_MODE) return;
    try { localStorage.setItem('moonABState', JSON.stringify(state)); } catch (_) {}
  }

  function storedIdentity(){
    if (TEST_MODE) return null;
    try {
      const saved = JSON.parse(localStorage.getItem(DISCUSSION_KEY));
      if (typeof saved?.key === 'string' && (typeof saved.name === 'string' || saved.name === null)) return saved;
    } catch (_) {}
    return null;
  }

  function saveIdentity(identity){
    discussionIdentity = identity;
    if (!TEST_MODE) {
      try {
        if (identity) localStorage.setItem(DISCUSSION_KEY, JSON.stringify(identity));
        else localStorage.removeItem(DISCUSSION_KEY);
      } catch (_) {}
    }
    updateDiscussionAccess();
  }

  function updateDiscussionAccess(){
    $('#returnDiscussion').classList.toggle('hidden', TEST_MODE || !discussionIdentity);
  }

  function makeKey(){
    return Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2,'0')).join('');
  }

  async function responseRequest(action, data = {}){
    if (TEST_MODE) {
      if (action === 'claimName') return {name:'LunarMoth-000'};
      if (!action) return {votes:{published:0, alternative:0, none:0}, comments:[]};
      return {};
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    const options = {credentials:'omit', cache:'no-store', signal:controller.signal};
    if (action) {
      options.method = 'POST';
      // A plain-text JSON body keeps this cross-origin request compatible with Apps Script.
      options.headers = {'Content-Type':'text/plain;charset=UTF-8'};
      options.body = JSON.stringify({action, ...data});
    }
    let result;
    try {
      const response = await fetch(RESPONSE_URL, options);
      if (!response.ok) throw new Error('Request failed');
      result = await response.json();
    } catch (_) {
      throw new Error('The response service could not be reached. Please try again.');
    } finally {
      clearTimeout(timeout);
    }
    if (result?.ok !== true) {
      const error = new Error(result?.error || 'The request could not be completed. Please try again.');
      error.rejected = result?.ok === false;
      throw error;
    }
    return result;
  }

  function setMessage(element, text){
    element.textContent = text;
    element.classList.toggle('hidden', !text);
  }

  function lockAnswers(form, submit){
    form.querySelectorAll('input, textarea, button').forEach(control=>{
      if (control !== submit) control.disabled = true;
    });
  }

  async function saveWithFeedback(button, errorOut, label, operation){
    if (saving) return;
    saving = true;
    const originalLabel = button.textContent;
    const formControls = button.form ? [...button.form.querySelectorAll('button, input, textarea')] : [button];
    const controls = [...formControls, $('#homeBtn')].filter(control => !control.disabled);
    controls.forEach(control => control.disabled = true);
    button.textContent = label;
    setMessage(errorOut, '');
    try {
      await operation();
    } catch (error) {
      // A definite rejection is safe to correct. A lost acknowledgement
      // retries the original answers and key, so it cannot change a submitted vote.
      if (error.rejected && (button.id === 'compareContinue' || button.id === 'postRevealContinue')) {
        if (button.id === 'compareContinue') pendingComparison = null;
        else pendingPostReveal = null;
        button.form.querySelectorAll('button, input, textarea').forEach(control => control.disabled = false);
      }
      setMessage(errorOut, error.message);
      errorOut.scrollIntoView({behavior:'smooth', block:'center'});
    } finally {
      controls.forEach(control => control.disabled = false);
      button.textContent = originalLabel;
      saving = false;
    }
  }

  function show(id){
    $$('.app-screen').forEach(s => s.classList.remove('active'));
    const el = $('#'+id);
    if (!el) return;
    el.classList.add('active');
    window.scrollTo({top:0, behavior:'instant'});
  }

  function values(form){ return Object.fromEntries(new FormData(form).entries()); }
  function answered(form, name){ return Boolean(form.querySelector(`input[name="${name}"]:checked`)); }

  // Q1 is recorded separately. Provenance blindness depends only on Q2/Q3:
  // Q2 yes and/or Q3 yes => Non-blinded. Only no/no => Blinded.
  function classify(){
    return (state.recognise === 'yes' || state.knowDifference === 'yes') ? 'Non-blinded' : 'Blinded';
  }

  function chooseOnlineOrder(){
    if (!state.order.length) state.order = Math.random() < 0.5 ? ['published','alternative'] : ['alternative','published'];
  }

  function setBookOrder(code){
    state.bookCode = code;
    state.order = code === 'Z' ? ['published','alternative'] : ['alternative','published'];
  }

  async function loadEnding(kind){
    if (endingCache[kind]) return endingCache[kind];
    const r = await fetch(ENDING_URLS[kind], {cache:'no-cache'});
    if (!r.ok) throw new Error(`Could not load ${kind} ending (${r.status}).`);
    const text = await r.text();
    if ((text.match(/<h2[ >]/gi) || []).length !== 2) throw new Error('Incomplete ending');
    endingCache[kind] = text;
    return endingCache[kind];
  }

  async function loadNovel(){
    if (novelSections.length) return;
    const r = await fetch('text/novel.html', {cache:'no-cache'});
    if (!r.ok) throw new Error(`Could not load novel (${r.status}).`);
    const html = await r.text();
    const holder = document.createElement('div');
    holder.innerHTML = html;
    const sections = [...holder.querySelectorAll('.chapter')];
    if (sections.length !== 25 || sections[0].dataset.chapter !== 'title' || sections[24].dataset.chapter !== 'XXIV') throw new Error('Incomplete novel');
    novelSections = sections.map(el => ({
      html: el.innerHTML,
      chapter: el.dataset.chapter,
      title: el.dataset.title || ''
    }));
  }

  function renderNovelChapterNav(){
    const nav=$('#onlineChapterNav');
    if(!nav) return;
    const buttons=novelSections.map((section,index)=>({section,index})).filter(x=>x.section.chapter!=='title').map(({section,index})=>{
      const active=index===state.readerIndex ? ' active' : '';
      const current=index===state.readerIndex ? ' aria-current="page"' : '';
      const title=section.title ? ` title="Chapter ${section.chapter}: ${section.title.replace(/"/g,'&quot;')}"` : '';
      return `<button type="button" class="${active.trim()}" data-reader-index="${index}"${current}${title}>${section.chapter}</button>`;
    }).join('');
    nav.innerHTML=`<span class="chapter-jump-label">Jump to chapter</span>${buttons}`;
  }

  function renderEndingChapterNav(navSelector,articleId,activeChapter='XXV'){
    const nav=$(navSelector);
    if(!nav) return;
    nav.innerHTML=`<span class="chapter-jump-label">Jump to chapter</span>${['XXV','XXVI'].map(ch=>`<button type="button" class="${ch===activeChapter?'active':''}" data-ending-article="${articleId}" data-ending-nav="${nav.id}" data-ending-chapter="${ch}"${ch===activeChapter?' aria-current="page"':''}>${ch}</button>`).join('')}`;
  }

  function jumpToEndingChapter(articleId,navId,chapter){
    const article=$('#'+articleId);
    if(!article) return;
    const heading=[...article.querySelectorAll('h2')].find(h=>h.textContent.trim().startsWith(chapter));
    if(!heading) return;
    const nav=$('#'+navId);
    if(nav){
      nav.querySelectorAll('button[data-ending-chapter]').forEach(btn=>{
        const isCurrent=btn.dataset.endingChapter===chapter;
        btn.classList.toggle('active',isCurrent);
        if(isCurrent) btn.setAttribute('aria-current','page'); else btn.removeAttribute('aria-current');
      });
    }
    heading.scrollIntoView({behavior:'smooth',block:'start'});
  }

  async function startOnlineReading(){
    const request = ++readerRequest;
    const navigation = $('#onlineReader .reader-nav');
    navigation.classList.add('hidden');
    $('#readerNext').disabled = true;
    $('#readerPrev').disabled = true;
    $('#onlineChapterNav').replaceChildren();
    $('#onlineReaderText').textContent = 'Loading the novel…';
    $('#retryReader').classList.add('hidden');
    setMessage($('#readerError'), '');
    show('onlineReader');
    try {
      await Promise.all([loadNovel(), loadEnding('published'), loadEnding('alternative')]);
      if (request !== readerRequest) return;
      state.readerIndex = Math.max(0, Math.min(state.readerIndex || 0, novelSections.length));
      await renderReaderSegment();
      if (request !== readerRequest) return;
      navigation.classList.remove('hidden');
      $('#readerNext').disabled = false;
    } catch {
      if (request !== readerRequest) return;
      $('#onlineReaderText').textContent = '';
      setMessage($('#readerError'), 'The book could not be loaded. Check your connection and try again. Your answers are still here.');
      $('#retryReader').classList.remove('hidden');
    }
  }

  $('#retryReader').addEventListener('click', startOnlineReading);

  async function renderReaderSegment(){
    const i = state.readerIndex;
    const totalNovel = novelSections.length;
    const isEnding = i === totalNovel;
    if (isEnding) {
      $('#onlineReaderText').innerHTML = await loadEnding(state.order[0]);
      renderEndingChapterNav('#onlineChapterNav','onlineReaderText','XXV');
      $('#readerStatus').textContent = 'First final act';
      $('#readerNext').textContent = 'I’ve finished this ending';
    } else {
      $('#onlineReaderText').innerHTML = novelSections[i].html;
      renderNovelChapterNav();
      if (novelSections[i].chapter === 'title') $('#readerStatus').textContent = 'Title page';
      else $('#readerStatus').textContent = `Chapter ${novelSections[i].chapter} of XXIV`;
      $('#readerNext').textContent = 'Next';
    }
    $('#readerPrev').disabled = i === 0;
    saveState();
    window.scrollTo({top:0,behavior:'instant'});
  }

  function makeScale(name){
    return Array.from({length:9},(_,i)=>`<label><input type="radio" name="${name}" value="${i+1}">${i+1}</label>`).join('');
  }

  function surveyMarkup(which, includeReadAhead=false){
    return `
      ${includeReadAhead ? `<fieldset class="q"><legend>Book-reading check: before answering these questions, had you already read any of the second final act in your book?</legend><div class="choices"><label><input type="radio" name="readAhead" value="yes">Yes</label><label><input type="radio" name="readAhead" value="no">No</label></div></fieldset>` : ''}
      <div class="q"><label>1. How much did you enjoy this ending?</label><div class="scale">${makeScale(which+'_enjoy')}</div><div class="scale-note"><span>1 · not at all</span><span>9 · extremely</span></div></div>
      <div class="q"><label>2. How well did this ending fit the novel that came before it?</label><div class="scale">${makeScale(which+'_fit')}</div><div class="scale-note"><span>1 · very poorly</span><span>9 · extremely well</span></div></div>
      <div class="q"><label>3. How satisfying did you find it as an ending to the novel?</label><div class="scale">${makeScale(which+'_satisfying')}</div><div class="scale-note"><span>1 · not at all</span><span>9 · extremely</span></div></div>
      <div class="q"><label>4. Optional: What are your thoughts on this ending?</label><textarea name="${which}_thoughts" maxlength="49999"></textarea><p class="small muted">This comment goes to the project organiser and won’t appear in the public discussion.</p></div>
      <p id="${which}SurveyError" class="small warning hidden" role="alert"></p>
      <div class="actions"><button type="button" class="secondary surveyBack" data-which="${which}">Back</button><button type="button" class="surveyContinue" data-which="${which}">Continue</button></div>`;
  }

  function buildSurveys(){
    $('#survey1Form').innerHTML = surveyMarkup('first', state.mode === 'book');
    $('#survey2Form').innerHTML = surveyMarkup('second', false);
  }

  function resetFormsForNewRun(){
    $('#screeningForm').reset();
    $('#compareForm').reset();
    $('#postRevealForm').reset();
    $$('#compareForm :disabled, #postRevealForm :disabled').forEach(control => control.disabled = false);
    $('#screeningError').classList.add('hidden');
    $('#compareError').classList.add('hidden');
    $('#postRevealError').classList.add('hidden');
    $('#newPreferenceWrap').classList.add('hidden');
  }

  function validateEndingSurvey(which){
    const form = which === 'first' ? $('#survey1Form') : $('#survey2Form');
    const missing = ['enjoy','fit','satisfying'].some(k => !answered(form, `${which}_${k}`));
    const readAheadMissing = which === 'first' && state.mode === 'book' && !answered(form,'readAhead');
    const err = $('#'+which+'SurveyError');
    if (missing || readAheadMissing) {
      err.textContent = readAheadMissing
        ? 'Please answer the book-reading check and all three rating questions before continuing. The comments box is optional.'
        : 'Please answer all three rating questions before continuing. The comments box is optional.';
      err.classList.remove('hidden');
      err.scrollIntoView({behavior:'smooth',block:'center'});
      return false;
    }
    err.classList.add('hidden');
    return true;
  }

  function firstKindLabel(){ return state.order[0] === 'published' ? 'Published ending' : 'Alternative ending'; }
  function preferredKind(){
    const p=state.comparison.preferred;
    if (p==='none') return 'No preference';
    if (p==='first') return state.order[0]==='published' ? 'Published ending' : 'Alternative ending';
    if (p==='second') return state.order[1]==='published' ? 'Published ending' : 'Alternative ending';
    return '—';
  }

  function renderResults(){
    $('#blindnessOut').textContent = state.blindness || '—';
    $('#modeOut').textContent = state.mode === 'book' ? 'Printed book' : 'Online';
    $('#orderOut').textContent = firstKindLabel();
    $('#preferenceOut').textContent = preferredKind();
    $('#readBeforeOut').textContent = state.readBefore === 'yes' ? 'Yes' : 'No';
    const sequenceBox=$('#sequenceBox');
    if(state.mode==='book'){
      sequenceBox.classList.remove('hidden');
      $('#sequenceOut').textContent = state.readAhead === 'yes' ? 'Read ahead before first survey' : 'Followed the instructed order';
    } else sequenceBox.classList.add('hidden');
    const f=state.firstRatings.first_thoughts?.trim();
    const s=state.secondRatings.second_thoughts?.trim();
    const w=state.comparison.whyPreferred?.trim();
    $('#firstCommentOut').textContent=f || 'No comment entered.';
    $('#secondCommentOut').textContent=s || 'No comment entered.';
    $('#preferenceCommentOut').textContent=w || 'No comment entered.';
  }

  async function refreshSharedResults(){
    const request = ++resultsRequest;
    setMessage($('#sharedResultsStatus'), 'Loading reader votes and comments…');
    $('#retrySharedResults').classList.add('hidden');
    try {
      const {votes, comments} = await responseRequest();
      if (request !== resultsRequest) return;
      $('#publishedVotes').textContent = votes.published;
      $('#alternativeVotes').textContent = votes.alternative;
      $('#noPreferenceVotes').textContent = votes.none;
      $('#voteTotals').classList.remove('hidden');
      const posts = comments.map(comment => {
        const post = document.createElement('article');
        post.className = 'discussion-comment';
        const author = document.createElement('strong');
        author.textContent = comment.name;
        const text = document.createElement('p');
        text.textContent = comment.text;
        post.append(author, text);
        return post;
      });
      $('#discussionComments').replaceChildren(...posts);
      $('#discussionEmpty').classList.toggle('hidden', posts.length > 0);
      setMessage($('#sharedResultsStatus'), '');
    } catch (_) {
      if (request !== resultsRequest) return;
      setMessage($('#sharedResultsStatus'), 'Reader votes and comments could not be loaded.');
      $('#retrySharedResults').classList.remove('hidden');
    }
  }

  function renderDiscussionName(){
    const name = discussionIdentity?.name || '';
    $('#discussionName').textContent = name;
    $('#discussionForm').classList.toggle('hidden', !name);
  }

  async function loadDiscussionName(){
    if (discussionIdentity?.name || !discussionIdentity || nameRequestKey === discussionIdentity.key) return;
    const key = discussionIdentity.key;
    nameRequestKey = key;
    setMessage($('#discussionNameStatus'), 'Preparing your creature name…');
    $('#retryDiscussionName').classList.add('hidden');
    try {
      const {name} = await responseRequest('claimName', {identityKey:key});
      if (discussionIdentity?.key !== key) return;
      saveIdentity({key, name});
      renderDiscussionName();
      setMessage($('#discussionNameStatus'), '');
    } catch (error) {
      if (discussionIdentity?.key !== key) return;
      setMessage($('#discussionNameStatus'), error.message);
      $('#retryDiscussionName').classList.remove('hidden');
    } finally {
      if (nameRequestKey === key) nameRequestKey = null;
    }
  }

  function openResults(personal){
    $$('.personal-result').forEach(element => element.classList.toggle('hidden', !personal));
    if (personal) {
      renderResults();
      if (!discussionIdentity) saveIdentity({key:makeKey(), name:null});
    }
    renderDiscussionName();
    setMessage($('#discussionError'), '');
    setMessage($('#discussionSuccess'), '');
    show('results');
    void refreshSharedResults();
    void loadDiscussionName();
  }

  function startQuestionnaire(mode){
    ++readerRequest;
    paused = null;
    $('#resumeReading').classList.add('hidden');
    if (discussionIdentity) saveIdentity(null);
    surveyKey = makeKey();
    pendingComparison = null;
    pendingPostReveal = null;
    pendingComment = null;
    $('#discussionForm').reset();
    $('#discussionText').disabled = false;
    setMessage($('#discussionNameStatus'), '');
    $('#retryDiscussionName').classList.add('hidden');
    Object.assign(state,{
      mode, bookCode:null, readBefore:null, recognise:null, knowDifference:null, blindness:null,
      readAhead:null, order:[], readerIndex:0, firstRatings:{}, secondRatings:{}, comparison:{}, postReveal:{}
    });
    resetFormsForNewRun();
    buildSurveys();
    saveState();
    show(mode === 'online' ? 'screening' : 'bookCode');
  }

  function requestStart(mode){
    if (!discussionIdentity?.name) {
      startQuestionnaire(mode);
      return;
    }
    restartMode = mode;
    $$('[data-current-name]').forEach(element => element.textContent = discussionIdentity.name);
    setMessage($('#startOverError'), '');
    $('#startOverDialog').showModal();
  }

  // Home and mode selection
  $('#homeBtn').addEventListener('click',()=>{
    const current = $('.app-screen.active').id;
    if (current === 'home') return;
    ++readerRequest;
    if (current === 'results') paused = null;
    else paused = {id:current, scroll:window.scrollY};
    $('#resumeReading').classList.toggle('hidden', !paused);
    show('home');
  });
  $('#resumeReading').addEventListener('click', () => {
    if (!paused) return;
    const {id, scroll} = paused;
    paused = null;
    $('#resumeReading').classList.add('hidden');
    if (id === 'onlineReader' && $('#readerNext').disabled) {
      void startOnlineReading();
      return;
    }
    show(id);
    window.scrollTo({top:scroll, behavior:'instant'});
  });
  $('#startOnline').addEventListener('click',()=>requestStart('online'));
  $('#startBook').addEventListener('click',()=>requestStart('book'));
  $('#returnDiscussion').addEventListener('click',()=>openResults(false));
  $('#startOverDialog').addEventListener('cancel',event=>{
    if (saving) event.preventDefault();
  });
  $('#beginAgain').addEventListener('click',event=>{
    void saveWithFeedback(event.currentTarget, $('#startOverError'), 'Beginning again…', async ()=>{
      await responseRequest('retireName', {identityKey:discussionIdentity.key});
      $('#startOverDialog').close();
      startQuestionnaire(restartMode);
    });
  });
  updateDiscussionAccess();
  $('#bookCodeBack').addEventListener('click',()=>show('home'));
  $$('[data-book-code]').forEach(btn=>btn.addEventListener('click',()=>{
    const code = btn.dataset.bookCode;
    if (state.bookCode !== code) {
      if (state.bookCode) {
        Object.assign(state, {firstRatings:{}, secondRatings:{}, readAhead:null, comparison:{}, postReveal:{}});
        $('#compareForm').reset();
        $('#postRevealForm').reset();
        $('#compareError').classList.add('hidden');
        $('#postRevealError').classList.add('hidden');
        $('#newPreferenceWrap').classList.add('hidden');
        pendingComparison = pendingPostReveal = null;
      }
      setBookOrder(code);
      buildSurveys();
    }
    saveState();
    show('screening');
  }));

  $('#screeningBack').addEventListener('click',()=> show(state.mode==='book'?'bookCode':'home'));
  $('#screeningContinue').addEventListener('click',async()=>{
    const form=$('#screeningForm');
    const names=['readBefore','recognise','knowDifference'];
    if(names.some(n=>!answered(form,n))){
      $('#screeningError').classList.remove('hidden');
      $('#screeningError').scrollIntoView({behavior:'smooth',block:'center'});
      return;
    }
    $('#screeningError').classList.add('hidden');
    const v=values(form);
    state.readBefore=v.readBefore; state.recognise=v.recognise; state.knowDifference=v.knowDifference;
    state.blindness=classify();
    if(state.mode==='online') chooseOnlineOrder();
    saveState();
    if(state.mode==='book') show('bookFirst'); else await startOnlineReading();
  });

  // Chapter jump controls: only chapters within the reading text currently on screen.
  document.addEventListener('click',async e=>{
    const novelJump=e.target.closest('[data-reader-index]');
    if(novelJump){
      state.readerIndex=Number(novelJump.dataset.readerIndex);
      await renderReaderSegment();
      return;
    }
    const endingJump=e.target.closest('[data-ending-chapter]');
    if(endingJump){
      jumpToEndingChapter(endingJump.dataset.endingArticle,endingJump.dataset.endingNav,endingJump.dataset.endingChapter);
    }
  });

  // Online long read: full shared novel once, then first ending.
  $('#readerPrev').addEventListener('click',async()=>{
    if(state.readerIndex>0){state.readerIndex--; await renderReaderSegment();}
  });
  $('#readerNext').addEventListener('click',async()=>{
    if(state.readerIndex < novelSections.length){state.readerIndex++; await renderReaderSegment(); return;}
    show('survey1');
  });

  // Direct ending screen used when returning Back from Survey 1 online.
  $('#firstEndingDone').addEventListener('click',()=>show('survey1'));
  $('#bookFirstBack').addEventListener('click',()=>show('screening'));
  $('#bookFirstDone').addEventListener('click',()=>show('survey1'));

  // Survey handlers
  document.addEventListener('click',async e=>{
    const back=e.target.closest('.surveyBack');
    if(back){
      const which=back.dataset.which;
      if(which==='first'){
        if(state.mode==='book') show('bookFirst');
        else {
          $('#firstEndingText').innerHTML = await loadEnding(state.order[0]);
          renderEndingChapterNav('#firstEndingChapterNav','firstEndingText','XXV');
          show('firstEndingOnly');
        }
      } else {
        if(state.mode==='book') show('bookSecond'); else show('secondEnding');
      }
      return;
    }
    const cont=e.target.closest('.surveyContinue');
    if(!cont) return;
    const which=cont.dataset.which;
    if(!validateEndingSurvey(which)) return;
    const form=which==='first'?$('#survey1Form'):$('#survey2Form');
    const v=values(form);
    if(which==='first'){
      state.firstRatings=v;
      if(state.mode==='book') state.readAhead=v.readAhead || null;
      saveState();
      if(state.mode==='book') show('bookSecond');
      else {
        $('#secondEndingText').innerHTML = await loadEnding(state.order[1]);
        renderEndingChapterNav('#secondEndingChapterNav','secondEndingText','XXV');
        show('secondEnding');
      }
    } else {
      state.secondRatings=v; saveState(); show('compare');
    }
  });

  $('#secondEndingDone').addEventListener('click',()=>show('survey2'));
  $('#bookSecondBack').addEventListener('click',()=>show('survey1'));
  $('#bookSecondDone').addEventListener('click',()=>show('survey2'));

  $('#confidenceScale').innerHTML=makeScale('confidence');
  $('#surpriseScale').innerHTML=makeScale('surprise');
  buildSurveys();

  $('#compareBack').addEventListener('click',()=>show('survey2'));
  $('#compareContinue').addEventListener('click',event=>{
    const form=$('#compareForm');
    if (!pendingComparison) {
      if(!answered(form,'preferred') || !answered(form,'publishedGuess') || !answered(form,'confidence')){
        setMessage($('#compareError'), 'Please answer questions 1–3 before continuing. Question 4 is optional.');
        $('#compareError').scrollIntoView({behavior:'smooth',block:'center'}); return;
      }
      pendingComparison = values(form);
      lockAnswers(form, event.currentTarget);
    }
    const comparison = pendingComparison;
    void saveWithFeedback(event.currentTarget, $('#compareError'), 'Saving your vote…', async ()=>{
      await responseRequest('submitSurvey', {surveyKey, survey:{
        mode:state.mode, bookCode:state.bookCode, order:state.order,
        readBefore:state.readBefore, recognise:state.recognise, knowDifference:state.knowDifference,
        readAhead:state.readAhead, firstRatings:state.firstRatings, secondRatings:state.secondRatings, comparison
      }});
      state.comparison = comparison;
      saveState();
      const publishedPosition=state.order[0]==='published'?'first':'second';
      $('#revealText').innerHTML=`<p><strong>The ${publishedPosition} ending was the version published by H. G. Wells.</strong></p><p>The other ending was written for this edition.</p>`;
      show('reveal');
    });
  });

  $$('input[name="changed"]').forEach(x=>x.addEventListener('change',()=>{
    const yes=$('input[name="changed"][value="yes"]:checked');
    $('#newPreferenceWrap').classList.toggle('hidden',!yes);
    if (!yes) $$('#newPreferenceWrap input').forEach(input => input.checked = false);
  }));

  $('#postRevealContinue').addEventListener('click',event=>{
    const form=$('#postRevealForm');
    if (!pendingPostReveal) {
      const changed=form.querySelector('input[name="changed"]:checked')?.value;
      const mainMissing=!answered(form,'surprise') || !changed;
      const newPreferenceMissing=changed==='yes' && !answered(form,'newPreference');
      if(mainMissing || newPreferenceMissing){
        $('#postRevealError').textContent = mainMissing
          ? 'Please answer both questions before continuing.'
          : 'Please tell us which ending you prefer now before continuing.';
        $('#postRevealError').classList.remove('hidden');
        $('#postRevealError').scrollIntoView({behavior:'smooth',block:'center'}); return;
      }
      pendingPostReveal = values(form);
      if (changed !== 'yes') delete pendingPostReveal.newPreference;
      lockAnswers(form, event.currentTarget);
    }
    const postReveal = pendingPostReveal;
    void saveWithFeedback(event.currentTarget, $('#postRevealError'), 'Saving your response…', async ()=>{
      await responseRequest('submitPostReveal', {surveyKey, postReveal});
      state.postReveal = postReveal;
      saveState();
      openResults(true);
    });
  });

  $('#retrySharedResults').addEventListener('click',refreshSharedResults);
  $('#retryDiscussionName').addEventListener('click',loadDiscussionName);
  $('#discussionForm').addEventListener('submit',event=>{
    event.preventDefault();
    const field = $('#discussionText');
    const text = field.value.trim();
    if (!text) {
      setMessage($('#discussionError'), 'Please enter a comment before posting.');
      field.focus();
      return;
    }
    const identityKey = discussionIdentity?.key;
    if (!identityKey || saving) return;
    if (pendingComment?.text !== text) pendingComment = {key:makeKey(), text};
    const commentKey = pendingComment.key;
    setMessage($('#discussionSuccess'), '');
    void saveWithFeedback($('#postDiscussion'), $('#discussionError'), 'Posting…', async ()=>{
      await responseRequest('postComment', {identityKey, commentKey, text});
      pendingComment = null;
      field.value = '';
      setMessage($('#discussionSuccess'), 'Comment posted.');
      void refreshSharedResults();
    });
  });

  // Hidden developer/test controls. Append ?test=1 to the URL.
  if(TEST_MODE){
    const panel=document.createElement('div'); panel.id='testPanel';
    panel.innerHTML='<b>Test mode · sample responses only</b><br>' + [
      ['Home','home'],['Codes','bookCode'],['Screening','screening'],['Book 1','bookFirst'],['Survey 1','survey1'],['Book 2','bookSecond'],['Survey 2','survey2'],['Compare','compare'],['Reveal','reveal'],['Results','results']
    ].map(([label,id])=>`<button type="button" data-jump="${id}">${label}</button>`).join('') + '<br><button type="button" data-test-order="published">Online: Wells first</button><button type="button" data-test-order="alternative">Online: Alt first</button>';
    document.body.appendChild(panel);
    panel.addEventListener('click',async e=>{
      if (saving) return;
      const jump=e.target.dataset.jump;
      if(jump==='results') openResults(true);
      else if(jump) show(jump);
      const first=e.target.dataset.testOrder;
      if(first){ state.mode='online'; state.order=first==='published'?['published','alternative']:['alternative','published']; buildSurveys(); await loadNovel(); $('#secondEndingText').innerHTML=await loadEnding(state.order[1]); renderEndingChapterNav('#secondEndingChapterNav','secondEndingText','XXV'); $('#firstEndingText').innerHTML=await loadEnding(state.order[0]); renderEndingChapterNav('#firstEndingChapterNav','firstEndingText','XXV'); show('screening'); }
    });
  }
})();
