(() => {
  const header = document.querySelector('body > header, .app > header');
  const bar = header?.querySelector('.bar, .header-inner, .top-inner') ||
    (header?.querySelector(':scope > nav > .brand') ? header.querySelector(':scope > nav') : header);
  const brand = bar?.querySelector('.brand, .wordmark');
  const main = document.querySelector('main');
  const footer = document.querySelector('footer');
  const slot = document.createElement('div');
  const text = document.createElement('p');
  const notice = document.createElement('p');
  const account = document.createElement('div');
  slot.className = 'studio-account';
  account.className = 'studio-account-control';
  text.className = 'studio-remaining';
  text.hidden = true;
  text.setAttribute('aria-live','polite');
  notice.className = 'studio-notice';
  notice.setAttribute('role','status');
  notice.hidden = true;
  slot.append(account,notice);

  if (bar && brand) {
    bar.classList.add('studio-topbar');
    brand.classList.add('studio-brand');
    const links = document.createElement('div');
    links.className = 'studio-links';
    for (const child of [...bar.children]) {
      if (child !== brand) links.append(child);
    }
    bar.append(links,slot);
    const compact = matchMedia('(max-width: 640px)');
    function placeLinks() {
      if (compact.matches && footer) footer.append(links);
      else bar.insertBefore(links,slot);
    }
    compact.addEventListener('change',placeLinks);
    placeLinks();
  }

  function placeCount() {
    const copy = main?.querySelector('.product-intro :is(.hero-copy, .intro-copy)');
    const action = copy?.querySelector(':scope > :is(.hero-actions, .actions, #drop)');
    if (action && action.nextElementSibling !== text) action.after(text);
  }
  if (main) new MutationObserver(placeCount).observe(main,{childList:true,subtree:true});
  placeCount();

  let state;
  function render(data) {
    state = {...state,...data};
    if (state.signedIn || !Number.isInteger(state.remaining)) {
      text.hidden = true;
      return;
    }
    text.hidden = false;
    text.textContent = document.documentElement.lang === 'fr' ?
      (state.remaining+' essais restants sur 3') :
      (state.remaining+' of 3 guest uses left');
  }
  new MutationObserver(()=>{if(state)render(state);}).observe(document.documentElement,{attributes:true,attributeFilter:['lang']});

  function showError(message) {
    notice.textContent = message;
    notice.hidden = false;
  }
  async function path(name, body) {
    const response = await fetch('/studio-access/'+name,body === undefined ? {cache:'no-store'} : {
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
    });
    return {response,data:await response.json()};
  }
  let googleScript;
  function googleSignIn() {
    googleScript ||= new Promise((resolve,reject)=>{
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.onload = ()=>{
        const google = window.google?.accounts?.id;
        if (google) resolve(google);
        else reject(Error('Google sign-in is unavailable. Try again.'));
      };
      script.onerror = ()=>{ script.remove(); reject(Error('Google sign-in is unavailable. Try again.')); };
      document.head.append(script);
    }).catch(error=>{ googleScript = undefined; throw error; });
    return googleScript;
  }

  function setupAgeCheck(initial) {
    const dialog = document.createElement('dialog');
    dialog.className = 'studio-auth-dialog';
    dialog.setAttribute('aria-labelledby','studio-auth-title');
    dialog.innerHTML = `
      <button type="button" class="studio-dialog-close" aria-label="Close">×</button>
      <h2 id="studio-auth-title">Sign in</h2>
      <form class="studio-age-form">
        <fieldset class="studio-age-options">
          <legend>Select your age</legend>
          <label><input type="radio" name="ageGroup" value="under-13" required> Under 13</label>
          <label><input type="radio" name="ageGroup" value="13"> 13</label>
          <label><input type="radio" name="ageGroup" value="14-plus"> 14 or older</label>
        </fieldset>
        <button type="submit" class="studio-dialog-continue">Continue</button>
      </form>
      <div class="studio-google-button"></div>
      <p class="studio-auth-message" role="status" hidden></p>
      <p class="studio-auth-legal"><a href="https://memorymap.zotaalexers1.workers.dev/privacy.html">Privacy policy</a>
        <a href="https://memorymap.zotaalexers1.workers.dev/terms.html">Terms of use</a></p>`;
    document.body.append(dialog);
    const title = dialog.querySelector('h2');
    const form = dialog.querySelector('form');
    const submit = form.querySelector('[type=submit]');
    const googleButton = dialog.querySelector('.studio-google-button');
    const message = dialog.querySelector('.studio-auth-message');
    let restricted = initial.ageRestricted;
    function inform(value) {
      message.textContent = value;
      message.hidden = !value;
    }
    function showAgeQuestion() {
      form.reset();
      googleButton.replaceChildren();
      title.textContent = 'Sign in';
      form.hidden = restricted;
      inform(restricted ? 'Google sign-in is unavailable for your age. You can close this and continue as a guest.' : '');
    }
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'studio-sign-in';
    open.textContent = 'Sign in with Google';
    open.addEventListener('click',()=>{
      if (!submit.disabled) showAgeQuestion();
      dialog.showModal();
    });
    dialog.querySelector('.studio-dialog-close').addEventListener('click',()=>dialog.close());
    account.replaceChildren(open);

    form.addEventListener('submit',async event=>{
      event.preventDefault();
      if (submit.disabled || !form.reportValidity()) return;
      submit.disabled = true;
      inform('');
      const ageGroup = new FormData(form).get('ageGroup');
      try {
        const {response,data} = await path('age',{ageGroup});
        if (response.status === 403) {
          restricted = true;
          showAgeQuestion();
          return;
        }
        if (!response.ok) throw Error(data.error);
        if (!dialog.open) return;
        const google = await googleSignIn();
        if (!dialog.open) return;
        form.hidden = true;
        title.textContent = 'Continue with Google';
        google.initialize({client_id:data.clientId,nonce:data.nonce,callback:async ({credential})=>{
          try {
            const result = await path('sign-in',{credential});
            if (!result.response.ok) {
              showAgeQuestion();
              return inform(result.data.error);
            }
            location.reload();
          } catch { inform('Could not finish signing in. Try again.'); }
        }});
        google.renderButton(googleButton,{type:'standard',theme:'outline',size:'large',text:'continue_with',shape:'rectangular',width:Math.min(230,googleButton.clientWidth - 20)});
      } catch (error) { inform(error.message || 'Sign-in is unavailable. Try again.'); }
      finally { submit.disabled = false; }
    });
  }

  async function setup() {
    const {response,data} = await path('status');
    if (!response.ok) throw Error('Sign-in status is unavailable. Refresh to try again.');
    render(data);
    if (data.signedIn) {
      const signOut = document.createElement('button');
      signOut.type = 'button';
      signOut.textContent = 'Sign out';
      signOut.addEventListener('click',async ()=>{
        try {
          if (!(await path('sign-out',{})).response.ok) throw Error();
          location.reload();
        } catch { showError('Could not sign out. Try again.'); }
      });
      account.replaceChildren(signOut);
      return data;
    }
    setupAgeCheck(data);
    return data;
  }
  const init = setup().catch(error=>{showError(error.message);return null;});
  window.studioUse = async () => {
    if (!await init) return false;
    try {
      const {response,data} = await path('use',{});
      if (data.signedIn || Number.isInteger(data.remaining)) render(data);
      if (!response.ok) {
        showError(data.error || 'Could not check your guest uses.');
        if (response.status === 429) {
          slot.scrollIntoView({block:'nearest'});
          account.querySelector('button')?.focus();
        }
        return false;
      }
      notice.hidden = true;
      return true;
    } catch { showError('Could not check your guest uses. Try again.');return false; }
  };
})();
