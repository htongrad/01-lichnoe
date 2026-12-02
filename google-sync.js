(() => {
  'use strict';

  const settingsKey = 'paneli:01-lichnoe:google:v1';
  const dataKey = 'paneli:01-lichnoe:v1';
  const scopes = [
    'openid', 'email', 'https://www.googleapis.com/auth/calendar.events.owned',
    'https://www.googleapis.com/auth/drive.file'
  ];
  const dialog = document.querySelector('#google-dialog');
  const message = document.querySelector('#google-message');
  const settingsForm = document.querySelector('#google-form');
  const controls = settingsForm.elements;
  const connect = document.querySelector('#google-connect');
  const choose = document.querySelector('#google-folder');
  const run = document.querySelector('#google-run');
  const syncNow = document.querySelector('#sync-now');
  const disconnect = document.querySelector('#google-disconnect');
  let session, gis, pickerReady, busy = false, autoTimer;
  let hint = '';
  let damaged = false;

  function readSettings() {
    try {
      return JSON.parse(localStorage.getItem(settingsKey)) || {events:{}};
    } catch {
      damaged = true;
      return {events:{}};
    }
  }

  function store(settings) {
    localStorage.setItem(settingsKey, JSON.stringify(settings));
  }

  function freshSession() {
    return session && session.expires > Date.now() + 15000;
  }

  function announce(text) {
    window.dispatchEvent(new CustomEvent('panel-sync-status', {detail:text}));
  }

  function paint() {
    syncNow.disabled = busy;
    syncNow.setAttribute('aria-busy', String(busy));
    const settings = readSettings();
    for (const name of ['clientId', 'project', 'apiKey']) {
      const field = controls.namedItem(name);
      field.readOnly = Boolean(settings.account);
    }
    settingsForm.hidden = Boolean(settings.account);
    const signedIn = freshSession();
    connect.disabled = damaged || busy || !gis || signedIn;
    choose.disabled = damaged || busy || !signedIn || !pickerReady || Boolean(settings.account);
    run.disabled = damaged || busy || !signedIn || !settings.folder;
    disconnect.hidden = !signedIn;
    disconnect.disabled = busy;
    document.querySelector('#google-account').textContent =
      session?.email || settings.email || 'Google не подключён';
    document.querySelector('#google-destination').textContent = settings.folder?.name || 'Папка не выбрана';
    document.querySelector('#google-last').textContent =
      settings.last ? new Date(settings.last).toLocaleString('ru') : 'Ещё не запускалась';
    message.textContent = damaged ? 'Настройки Google недоступны на этом устройстве.' : hint;
  }

  function report(text) {
    hint = text;
    paint();
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      const timer = setTimeout(failed, 12000);
      function failed() {
        clearTimeout(timer);
        script.remove();
        reject(new Error('Google недоступен. Проверьте сеть и снова откройте настройки.'));
      }
      script.src = src;
      script.onload = () => { clearTimeout(timer); resolve(); };
      script.onerror = failed;
      document.head.append(script);
    });
  }

  async function prepareIdentity() {
    gis ||= loadScript('https://accounts.google.com/gsi/client').catch(() => { gis = null; });
    await gis;
    if (!window.google?.accounts?.oauth2) {
      gis = null;
      throw new Error('Вход Google недоступен. Проверьте сеть и повторите синхронизацию.');
    }
  }

  async function prepareLibraries() {
    try {
      await prepareIdentity();
      paint();
      if (!pickerReady) {
        await loadScript('https://apis.google.com/js/api.js');
        await new Promise((resolve, reject) => window.gapi.load('picker', {
          callback:resolve, onerror:reject, ontimeout:reject, timeout:12000
        }));
        pickerReady = Boolean(window.google?.picker);
      }
      paint();
    } catch (error) {
      report(error?.message || 'Выбор папки Google Диска недоступен. Попробуйте ещё раз.');
    }
  }

  async function request(url, options = {}, accepted = [], token = session?.token) {
    if (!token) throw new Error('Подключите Google снова.');
    const response = await fetch(url, {
      ...options,
      redirect:'error',
      headers:{...options.headers, Authorization:'Bearer ' + token},
      signal:AbortSignal.timeout(20000)
    });
    if (response.ok || accepted.includes(response.status)) return response;
    if (response.status === 401) {
      session = null;
      throw new Error('Сеанс Google закончился. Подключитесь снова.');
    }
    if (response.status === 403) throw new Error('Google отказал в доступе. Проверьте разрешения, подключённые API и доступ к папке.');
    throw new Error('Google вернул ошибку ' + response.status + '. Повторите синхронизацию.');
  }

  document.addEventListener('click', event => {
    if (!event.target.closest('[data-google-open]')) return;
    const settings = readSettings();
    for (const name of ['clientId', 'project', 'apiKey']) {
      controls.namedItem(name).value = settings[name] || '';
    }
    paint();
    dialog.showModal();
    prepareLibraries();
  });
  document.querySelector('#google-close').addEventListener('click', () => dialog.close());

  settingsForm.addEventListener('submit', event => {
    event.preventDefault();
    connect.click();
  });

  function connectGoogle(fromHeader = false) {
    if (busy || !window.google?.accounts?.oauth2) return;
    const settings = readSettings();
    const config = Object.fromEntries(['clientId', 'project', 'apiKey'].map(
      key => [key, fromHeader ? settings[key] : controls.namedItem(key).value.trim()]
    ));
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(config.clientId) ||
        !/^\d+$/.test(config.project) || !/^[\w-]+$/.test(config.apiKey)) {
      hint = 'Укажите Client ID, номер проекта и API-ключ выбора папки.';
      message.textContent = hint;
      if (fromHeader) announce(hint);
      return;
    }
    if (config.clientId !== settings.clientId || config.project !== settings.project || config.apiKey !== settings.apiKey) {
      delete settings.folder;
      session = null;
    }
    try {
      store({...settings,...config});
    } catch {
      report('Не удалось сохранить настройки Google в Chrome.');
      if (fromHeader) announce(hint);
      return;
    }
    busy = true;
    report('Вход в Google…');
    if (fromHeader) announce(hint);
    try {
      const client = window.google.accounts.oauth2.initTokenClient({
        client_id:config.clientId,
        scope:scopes.join(' '),
        include_granted_scopes:false,
        login_hint:settings.email || undefined,
        callback:async response => {
          try {
            if (response.error || !response.access_token) throw new Error('Google не предоставил доступ. Попробуйте ещё раз.');
            if (!window.google.accounts.oauth2.hasGrantedAllScopes(response, ...scopes.slice(2))) {
              throw new Error('Для синхронизации нужны разрешения на Календарь и выбранные файлы Диска.');
            }
            const result = await request('https://openidconnect.googleapis.com/v1/userinfo', {}, [], response.access_token);
            const account = await result.json();
            if (!account.sub || !account.email) throw new Error('Google не подтвердил аккаунт.');
            const current = readSettings();
            if (current.account && account.sub !== current.account) {
              throw new Error('Выберите ранее подключённый аккаунт: ' + current.email);
            }
            if (current.folder?.account !== account.sub) {
              delete current.folder;
              store(current);
            }
            session = {token:response.access_token, expires:Date.now() + Number(response.expires_in) * 1000, account:account.sub, email:account.email};
            hint = current.folder ? 'Можно запустить синхронизацию.' : 'Выберите папку «Личное» на Диске.';
          } catch (error) {
            hint = error.message || 'Не удалось войти в Google.';
          } finally {
            busy = false;
            paint();
          }
          if (fromHeader) {
            if (freshSession()) await synchronize(false, true);
            else announce(hint);
          }
        },
        error_callback:() => {
          busy = false;
          report('Окно Google закрыто или заблокировано. Повторите вход в Chrome.');
          if (fromHeader) announce(hint);
        }
      });
      client.requestAccessToken({prompt:settings.account ? '' : 'select_account'});
    } catch {
      busy = false;
      report('Не удалось открыть окно Google.');
      if (fromHeader) announce(hint);
    }
  }

  connect.addEventListener('click', () => connectGoogle());
  disconnect.addEventListener('click', () => {
    session = null;
    report('Сеанс Google завершён.');
  });

  choose.addEventListener('click', () => {
    if (!freshSession() || busy || !pickerReady) return;
    const settings = readSettings();
    const picker = window.google.picker;
    try {
      const view = new picker.DocsView(picker.ViewId.FOLDERS)
        .setIncludeFolders(true).setSelectFolderEnabled(true);
      const selectedAccount = session.account;
      new picker.PickerBuilder()
        .setOAuthToken(session.token).setDeveloperKey(settings.apiKey)
        .setAppId(settings.project).setOrigin(location.origin).setLocale('ru')
        .addView(view)
        .setCallback(async result => {
          if (result.action !== picker.Action.PICKED && result.action !== picker.Action.CANCEL) return;
          if (!dialog.open) dialog.showModal();
          if (result.action === picker.Action.CANCEL) return;
          busy = true;
          report('Проверяю папку…');
          try {
            const id = result.docs?.[0]?.id;
            if (!id || session?.account !== selectedAccount) throw new Error('Выберите папку заново.');
            const response = await request('https://www.googleapis.com/drive/v3/files/' +
              encodeURIComponent(id) + '?fields=id,name,mimeType,trashed,capabilities(canAddChildren)');
            const folder = await response.json();
            if (folder.mimeType !== 'application/vnd.google-apps.folder' || folder.trashed ||
                !folder.capabilities?.canAddChildren) {
              throw new Error('Выберите папку, в которой можно создавать файлы.');
            }
            const current = readSettings();
            if (current.account) throw new Error('Папка уже закреплена в другом окне панели.');
            current.folder = {id:folder.id, name:folder.name, account:selectedAccount};
            store(current);
            hint = 'Папка выбрана. Запустите первую синхронизацию.';
          } catch (error) {
            hint = error.message || 'Не удалось выбрать папку.';
          } finally {
            busy = false;
            paint();
          }
        }).build().setVisible(true);
      dialog.close();
    } catch {
      report('Google Диск не открыл выбор папки. Попробуйте в Chrome.');
    }
  });

  async function synchronize(automatic = false, fromHeader = false) {
    if (busy || !freshSession()) return;
    const token = session.token;
    busy = true;
    report('Синхронизация…');
    if (fromHeader) announce(hint);
    try {
      const work = async () => {
        if (!freshSession() || token !== session.token) throw new Error('Подключите Google снова.');
        const settings = readSettings();
        if (!settings.folder || settings.folder.account !== session.account ||
            (settings.account && settings.account !== session.account)) {
          throw new Error('Войдите в нужный аккаунт и выберите папку на Диске.');
        }
        // Read a fresh snapshot after taking the lock. Existing local entries are included.
        let raw;
        let data;
        do {
          raw = localStorage.getItem(dataKey);
          data = JSON.parse(raw) || {events:[],notes:[]};
          if (!Array.isArray(data.events) || !Array.isArray(data.notes)) {
            throw new Error('Не удалось прочитать локальные записи.');
          }
          settings.account = session.account;
          settings.email = session.email;
          const save = () => store(settings);
          save();
          const api = (url, opts, accepted) => request(url, opts, accepted, token);
          await window.panelGoogleMirror.mirrorCalendar(api, data.events, settings, save);
          await window.panelGoogleMirror.mirrorDrive(api, data, settings, save);
          settings.last = Date.now();
          save();
        } while (localStorage.getItem(dataKey) !== raw);
      };
      if (navigator.locks) await navigator.locks.request(settingsKey, work);
      else await work();
      hint = 'Календарь обновлён. На Диске сохранена новая копия.';
    } catch (error) {
      hint = error?.message ? 'Синхронизация прервана. ' + error.message : 'Синхронизация прервана. Повторите её.';
      if (automatic && !dialog.open) window.dispatchEvent(new CustomEvent('panel-google-error'));
    } finally {
      busy = false;
      paint();
      if (fromHeader) announce(hint);
    }
  }

  syncNow.addEventListener('click', async () => {
    if (busy) return;
    if (!navigator.onLine) {
      announce('Нет сети. Подключитесь к интернету и повторите синхронизацию.');
      return;
    }
    const settings = readSettings();
    if (freshSession() && settings.folder) {
      await synchronize(false, true);
      return;
    }
    if (!settings.account || !settings.folder) {
      announce('Сначала подключите Google. Настройки Google находятся внизу «Обзора».');
      return;
    }
    if (!window.google?.accounts?.oauth2) {
      busy = true;
      report('Загрузка входа Google…');
      announce(hint);
      try {
        await prepareIdentity();
      } catch (error) {
        announce(error.message);
        return;
      } finally {
        busy = false;
        paint();
      }
    }
    connectGoogle(true);
  });

  if (readSettings().account) prepareIdentity().catch(() => {});

  run.addEventListener('click', () => synchronize());
  function schedule() {
    if (!readSettings().account || !freshSession() || !navigator.onLine) return;
    clearTimeout(autoTimer);
    autoTimer = setTimeout(() => synchronize(true), 500);
  }
  window.addEventListener('panel-data-changed', schedule);
  window.addEventListener('online', schedule);
})();
