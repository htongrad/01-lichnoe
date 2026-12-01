(() => {
  'use strict';

  const calendar = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
  const drive = 'https://www.googleapis.com/drive/v3/files';
  const upload = 'https://www.googleapis.com/upload/drive/v3/files';
  const label = '01-lichnoe';
  const json = (method, body) => ({
    method,
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify(body)
  });

  function calendarBody(event) {
    const nextDay = new Date(event.date + 'T00:00:00Z');
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    const dateTime = time => new Date(event.date + 'T' + time).toISOString();
    return {
      summary: event.title,
      description: event.body || '',
      start: event.allDay ? {date:event.date} : {dateTime:dateTime(event.start)},
      end: event.allDay ? {date:nextDay.toISOString().slice(0, 10)} : {dateTime:dateTime(event.end)},
      extendedProperties: {private:{panel:label}}
    };
  }

  async function mirrorCalendar(api, events, state, save) {
    const current = new Map(events.map(item => [item.id, item]));
    for (const [id, tracked] of Object.entries(state.events)) {
      if (current.has(id)) continue;
      await api(calendar + '/' + tracked.googleId + '?sendUpdates=none', {method:'DELETE'}, [404, 410]);
      delete state.events[id];
      save();
    }
    for (const event of events) {
      // The local UUID gives retries the same Google-compatible ID.
      const googleId = 'l01' + event.id.replaceAll('-', '').toLowerCase();
      const body = calendarBody(event);
      const signature = JSON.stringify(body);
      const tracked = state.events[event.id];
      if (tracked?.signature === signature) continue;
      const itemUrl = calendar + '/' + googleId + '?sendUpdates=none';
      if (!tracked) {
        state.events[event.id] = {googleId};
        save();
      }
      let needsInsert = !tracked?.signature;
      if (!needsInsert) {
        const response = await api(itemUrl, json('PATCH', body), [404, 410]);
        needsInsert = response.status === 404 || response.status === 410;
      }
      if (needsInsert) {
        const response = await api(calendar + '?sendUpdates=none', json('POST', {id:googleId,...body}), [409]);
        if (response.status === 409) {
          await api(itemUrl, json('PATCH', {...body,status:'confirmed'}));
        }
      }
      state.events[event.id] = {googleId, signature};
      save();
    }
  }

  async function mirrorDrive(api, data, state, save) {
    const snapshot = JSON.stringify({format:1,panel:label,events:data.events,notes:data.notes}, null, 2) + '\n';
    if (state.backupReady) {
      const response = await api(upload + '/' + encodeURIComponent(state.fileId) + '?uploadType=media', {
        method:'PATCH', headers:{'Content-Type':'application/json; charset=UTF-8'}, body:snapshot
      }, [404]);
      if (response.status !== 404) return;
      delete state.fileId;
      state.backupReady = false;
      save();
    }
    if (!state.fileId) {
      const response = await api(drive + '/generateIds?count=1&space=drive');
      state.fileId = (await response.json()).ids[0];
      if (!state.fileId) throw new Error('Google Диск не выдал идентификатор файла.');
      save();
    }

    const boundary = 'panel_' + crypto.randomUUID();
    const metadata = {id:state.fileId, name:'01-lichnoe.json', mimeType:'application/json', parents:[state.folder.id]};
    const response = await api(upload + '?uploadType=multipart', {
      method:'POST',
      headers:{'Content-Type':'multipart/related; boundary=' + boundary},
      body:'--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
        JSON.stringify(metadata) + '\r\n--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
        snapshot + '\r\n--' + boundary + '--\r\n'
    }, [409]);
    if (response.status === 409) {
      await api(upload + '/' + encodeURIComponent(state.fileId) + '?uploadType=media', {
        method:'PATCH', headers:{'Content-Type':'application/json; charset=UTF-8'}, body:snapshot
      });
    }
    state.backupReady = true;
    save();
  }

  window.panelGoogleMirror = {mirrorCalendar,mirrorDrive};
})();
