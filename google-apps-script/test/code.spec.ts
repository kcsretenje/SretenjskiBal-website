// Datumi u testu i u skripti računaju se u istoj zoni kao tabela.
process.env.TZ = 'Europe/Ljubljana';

import { beforeEach, describe, expect, it } from 'vitest';
import { FakeSheet, Formula, GasEnv, loadAppsScript } from './helpers/gas-fakes.js';

function reservation(overrides: Record<string, unknown> = {}) {
  return {
    requestId: crypto.randomUUID(),
    fullName: 'Ana Anić',
    email: 'ana@primer.si',
    phone: '+386 40 123 456',
    tickets: [{ ticketType: 'SVECANA', count: 2 }],
    invoice: { needed: false },
    diet: '',
    dietConsent: false,
    privacyPolicyVersion: '2026-10-27',
    note: 'Sedimo sa porodicom Petrović.',
    source: 'PREPORUKA',
    sourceOther: '',
    locale: 'sr',
    pageUrl: '/rezervacija',
    utm: { source: 'facebook', campaign: 'bal2027' },
    website: '',
    elapsedMs: 30000,
    ...overrides,
  };
}

function daysFromToday(n: number): Date {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 10, 0);
}

describe('Apps Script (Code.gs)', () => {
  let gas: GasEnv;
  let res: FakeSheet;
  let settings: FakeSheet;
  let H: string[];
  let COL: Record<string, string>;

  const post = (body: object) => JSON.parse((gas.ctx.doPost({ postData: { contents: JSON.stringify(body) } }) as { content: string }).content);
  const create = (r: object, captcha = 'ok-token') => post({ action: 'create', reservation: r, captcha });
  const contact = (m: object, captcha = 'ok-token') => post({ action: 'contact', contact: m, captcha });
  const message = (overrides: Record<string, unknown> = {}) => ({
    firstName: 'Marko',
    lastName: 'Marković',
    email: 'Marko@Primer.si',
    topic: 'PARTNERSTVO',
    message: 'Zainteresovani smo za partnerstvo na balu.',
    consent: true,
    website: '',
    elapsedMs: 20000,
    ...overrides,
  });
  const cell = (row: number, key: string) => res.data[row - 1][H.indexOf(COL[key])];
  const cellAt = cell;
  const setCellAt = (row: number, key: string, v: unknown) => { res.data[row - 1][H.indexOf(COL[key])] = v; };
  const setSetting = (key: string, value: unknown) => {
    const row = settings.data.find((r) => r[0] === key);
    if (row) row[1] = value;
    else settings.data.push([key, value, '']);
  };
  /** Red rezervacije kao da ga je osoba zadužena za karte dopunila u tabeli. */
  const addRow = (fields: Record<string, unknown>) => {
    res.data.push(H.map((h) => {
      const key = Object.keys(COL).find((k) => COL[k] === h)!;
      return key in fields ? fields[key] : '';
    }));
    return res.data.length;
  };

  beforeEach(() => {
    gas = loadAppsScript();
    H = gas.get<string[]>('HEADERS');
    COL = gas.get<Record<string, string>>('COL');
    res = new FakeSheet('Rezervacije');
    res.data.push([...H]);
    settings = new FakeSheet('Podešavanja');
    settings.data.push(['Podešavanje', 'Vrednost', 'Opis']);
    for (const [k, v] of gas.get<[string, unknown][]>('SETTINGS')) settings.data.push([k, v, '']);
    setSetting('BOOKING_OPEN', true);
    setSetting('PAYEE', 'Kulturni centar Sretenje, Maribor');
    setSetting('IBAN', 'SI56 0000 0000 0000 000');
    setSetting('BIC', '');
    setSetting('BANK', '');
    // Testovi rokova su pisani za 7 + 2 dana; podrazumevano je 3 + 1 (proverava poseban test).
    setSetting('PAYMENT_DAYS', 7);
    setSetting('GRACE_DAYS', 2);
    gas.sheets.set('Rezervacije', res);
    gas.sheets.set('Podešavanja', settings);
  });

  it('podrazumevani rokovi: 3 dana za uplatu, 1 dan posle podsetnika', () => {
    const def = Object.fromEntries(gas.get<[string, unknown][]>('SETTINGS').map(([k, v]) => [k, v]));
    expect(def.PAYMENT_DAYS).toBe(1);
    expect(def.GRACE_DAYS).toBe(1);
  });

  it('potvrda rezervacije može ponovo da se pošalje iz podataka iz tabele (red tabele, ne podaci sa forme)', () => {
    create(reservation({ firstName: 'Ana', lastName: 'Anić', tickets: [{ ticketType: 'SVECANA', count: 2 }],
      guests: [{ firstName: 'Marko', lastName: 'Anić', email: 'marko@primer.si', phone: '+386 41 222 333' }] }));
    const num = String(res.data[1][H.indexOf(COL.number)]);
    gas.outbox.length = 0;
    gas.ctx.updateReservation_(num, (r: Record<string, unknown>) => { gas.ctx.sendGuestMail_('received', r, gas.ctx.readSettings_()); return {}; });
    const mail = gas.outbox.find((m) => m.to === 'ana@primer.si')!;
    expect(mail.subject).toBe('Rezervacija ' + num);
    expect(mail.htmlBody).toContain('Marko Anić');
  });

  describe('kolone za ekipu', () => {
    it('stara „Administrativna napomena" postaje „Komentar" (podaci ostaju), a dodaje se „Način plaćanja"', () => {
      const i = H.indexOf(COL.adminNote);
      res.data[0][i] = 'Administrativna napomena';
      res.data[0] = res.data[0].filter((h) => h !== COL.paymentMethod);
      res.data.push(res.data[0].map((h) => (h === 'Administrativna napomena' ? 'zvati pre bala' : h === COL.number ? '27009' : '')));
      gas.ctx.openTable_();
      expect(res.data[0]).toContain('Komentar');
      expect(res.data[0]).not.toContain('Administrativna napomena');
      expect(res.data[0]).toContain('Način plaćanja');
      expect(res.data[1][res.data[0].indexOf('Komentar')]).toBe('zvati pre bala');
      expect(gas.get<string[]>('PAYMENT_METHODS')).toEqual(['Na račun', 'Gotovina']);
    });
  });

  describe('web app', () => {
    it('nepoznata akcija ili neispravan zahtev', () => {
      expect(post({ action: 'brisanje' })).toEqual({ ok: false, code: 'BAD_REQUEST' });
      expect(JSON.parse(gas.ctx.doPost({ postData: { contents: 'nije json' } }).content)).toEqual({ ok: false, code: 'BAD_REQUEST' });
    });

    it('vraća status iz taba Podešavanja (bez ključa — sajt ga čita direktno)', () => {
      expect(post({ action: 'status' })).toEqual({ ok: true, open: true });
      setSetting('BOOKING_OPEN', false);
      expect(post({ action: 'status' })).toEqual({ ok: true, open: false });
    });

    it('bez taba Podešavanja rezervacije su zatvorene', () => {
      gas.sheets.delete('Podešavanja');
      expect(post({ action: 'status' }).open).toBe(false);
      expect(create(reservation())).toEqual({ ok: false, code: 'BOOKING_CLOSED' });
    });
  });

  describe('nova rezervacija', () => {
    it('upisuje jedan red sa svim podacima i dodeljuje broj 27001', () => {
      const out = create(reservation({ invoice: { needed: true, companyName: 'Firma d.o.o.', companyAddress: 'Glavni trg 1, Maribor', companyCountry: 'SI', taxId: 'SI12345678', vatPayer: true } }));
      expect(out).toMatchObject({ ok: true, duplicate: false, reservationNumber: '27001', adminMailSent: true, guestMailSent: true });
      expect(res.data).toHaveLength(2);
      expect(cell(2, 'number')).toBe('27001');
      expect(cell(2, 'status')).toBe('NOVA');
      expect(cell(2, 'createdAt')).toBeInstanceOf(Date);
      expect(cell(2, 'ticketType')).toBe('Svečana');
      expect(cell(2, 'ticketCount')).toBe(2);
      expect(H).not.toContain('Imena gostiju');
      expect(cell(2, 'invoice')).toBe('DA');
      expect(cell(2, 'company')).toBe('Naziv: Firma d.o.o.\nSedež: Glavni trg 1, Maribor\nDržava: Slovenija\nDavčna številka: SI12345678');
      expect(cell(2, 'source')).toBe('Preporuka prijatelja');
      expect(cell(2, 'locale')).toBe('sr');
      expect(cell(2, 'utm')).toBe('utm_source=facebook; utm_campaign=bal2027');
      expect(cell(2, 'systemNote')).toContain('Obaveštenje organizatoru poslato. Potvrda gostu poslata.');
    });

    it('dodeljuje uzastopne brojeve', () => {
      expect(create(reservation()).reservationNumber).toBe('27001');
      expect(create(reservation()).reservationNumber).toBe('27002');
      expect(create(reservation()).reservationNumber).toBe('27003');
    });

    it('nastavlja od najvećeg broja koji već postoji u tabeli', () => {
      addRow({ number: '27005', status: 'PLAĆENO' });
      addRow({ number: 27002 }); // broj upisan kao broj, ne tekst
      expect(create(reservation()).reservationNumber).toBe('27006');
    });

    it('ne koristi ponovo broj obrisanog poslednjeg reda', () => {
      create(reservation());
      create(reservation());
      res.data.pop(); // neko obriše red 27002
      expect(create(reservation()).reservationNumber).toBe('27003');
    });

    it('godina bala se podešava na jednom mestu (BALL_YEAR)', () => {
      create(reservation());
      setSetting('BALL_YEAR', 2028);
      expect(create(reservation()).reservationNumber).toBe('28001');
    });

    it('isti zahtev poslat ponovo vraća isti broj, bez novog reda i mejlova', () => {
      const r = reservation();
      const first = create(r);
      const mails = gas.outbox.length;
      const again = create(r);
      expect(again).toEqual({ ok: true, duplicate: true, reservationNumber: first.reservationNumber });
      expect(res.data).toHaveLength(2);
      expect(gas.outbox).toHaveLength(mails);
    });

    it('kad su rezervacije zatvorene ništa se ne upisuje', () => {
      setSetting('BOOKING_OPEN', false);
      expect(create(reservation())).toEqual({ ok: false, code: 'BOOKING_CLOSED' });
      expect(res.data).toHaveLength(1);
      expect(gas.outbox).toHaveLength(0);
    });

    it('proverava podatke i u skripti', () => {
      expect(create(reservation({ tickets: [] })).fields).toEqual(['tickets']);
      expect(create(reservation({ tickets: [{ ticketType: 'GALERIJA', count: 0 }] })).fields).toEqual(['tickets.0.count']);
      expect(create(reservation({ tickets: [{ ticketType: 'GALERIJA', count: 1.5 }] })).fields).toEqual(['tickets.0.count']);
      expect(create(reservation({ tickets: [{ ticketType: 'VIP', count: 1 }] })).fields).toEqual(['tickets.0.ticketType']);
      expect(create(reservation({ tickets: [{ ticketType: 'GALERIJA', count: 1 }, { ticketType: 'GALERIJA', count: 1 }] })).fields).toEqual(['tickets.1.ticketType']);
      expect(create(reservation({ tickets: [{ ticketType: 'GALERIJA', count: 101 }] })).fields).toEqual(['tickets']);
      expect(create(reservation({ invoice: { needed: true, companyName: 'Firma' } })).fields).toEqual(['invoice.companyAddress', 'invoice.companyCountry', 'invoice.taxId']);
      expect(create(reservation({ email: 'nije-mejl' })).fields).toContain('email');
      expect(create(reservation({ source: 'NESTO' })).fields).toContain('source');
      expect(res.data).toHaveLength(1);
    });

    it('ostali gosti se upisuju na početak napomene, a nepotpun gost se odbija', () => {
      create(reservation({
        tickets: [{ ticketType: 'GALERIJA', count: 2 }],
        guests: [{ firstName: 'Maja', lastName: 'Anić', email: 'MAJA@primer.si', phone: '+386 41 222 333' }],
      }));
      expect(cell(2, 'note')).toBe('Gost 2: Maja Anić, maja@primer.si, +386 41 222 333\nSedimo sa porodicom Petrović.');
      const bad = create(reservation({ guests: [{ firstName: 'Maja', lastName: '', email: 'x', phone: '1' }] }));
      expect(bad.fields).toEqual(['guests.0']);
    });

    it('unos koji liči na formulu ostaje običan tekst', () => {
      create(reservation({ fullName: '=HYPERLINK("http://zlo.example","klik")', note: '@SUM(A1:A9)', diet: '-2+3', dietConsent: true }));
      const row = res.data[1];
      expect(row.some((c) => c instanceof Formula)).toBe(false);
      expect(cell(2, 'fullName')).toBe('=HYPERLINK("http://zlo.example","klik")');
      expect(cell(2, 'phone')).toBe('+386 40 123 456');
      expect(cell(2, 'note')).toBe('@SUM(A1:A9)');
      expect(cell(2, 'diet')).toBe('-2+3');
    });

    it('mešoviti tipovi karata (za kasnije proširenje) se vide u redu', () => {
      create(reservation({ tickets: [{ ticketType: 'SVECANA', count: 2 }, { ticketType: 'GALERIJA', count: 1 }] }));
      expect(cell(2, 'ticketType')).toBe('Svečana ×2, Galerija ×1');
      expect(cell(2, 'ticketCount')).toBe(3);
      expect(cell(2, 'amount')).toBe(350);
    });

    it('iznos za uplatu se predlaže po cenama iz podešavanja', () => {
      create(reservation()); // 2 × Svečana
      create(reservation({ tickets: [{ ticketType: 'GALERIJA', count: 3 }] }));
      expect([cell(2, 'amount'), cell(3, 'amount')]).toEqual([280, 210]);
      expect(gas.outbox.find((m) => m.subject.endsWith('27001') && m.to === 'info@kcsretenje.si')!.body).toContain('Iznos (po cenama iz podešavanja): 280,00 EUR');
      setSetting('PRICE_GALERIJA', 95);
      create(reservation({ tickets: [{ ticketType: 'GALERIJA', count: 1 }] }));
      expect(cell(4, 'amount')).toBe(95);
      setSetting('PRICE_GALERIJA', '');
      expect(create(reservation({ tickets: [{ ticketType: 'GALERIJA', count: 1 }] }))).toMatchObject({ ok: true });
      expect(cell(5, 'amount')).toBe('');
    });

    it('naziv tipa karte: u tabeli na srpskom, u mejlu gostu preveden', () => {
      const gallery = [{ ticketType: 'GALERIJA', count: 2 }];
      const gala = [{ ticketType: 'SVECANA', count: 1 }];
      create(reservation({ tickets: gala, locale: 'sl', email: 'sl@primer.si' }));
      create(reservation({ tickets: gallery, locale: 'en', email: 'en@primer.si' }));
      expect(cell(2, 'ticketType')).toBe('Svečana');
      expect(cell(3, 'ticketType')).toBe('Galerija');
      expect(gas.outbox.find((m) => m.to === 'sl@primer.si')!.body).toContain('Vrsta vstopnice: Svečana vstopnica');
      expect(gas.outbox.find((m) => m.to === 'en@primer.si')!.body).toContain('Ticket type: Gallery');
    });

    it('ishrana: posebna kolona, istaknuta u mejlu organizatoru i potvrđena gostu', () => {
      create(reservation({ diet: 'Jedna osoba bez glutena, jedna vegetarijanska.', dietConsent: true }));
      expect(cell(2, 'diet')).toBe('Jedna osoba bez glutena, jedna vegetarijanska.');
      const admin = gas.outbox.find((m) => m.to === 'info@kcsretenje.si')!;
      expect(admin.subject).toBe('Nova rezervacija za Sretenjski bal — 27001 · posebna ishrana');
      expect(admin.body).toContain('ISHRANA I ALERGIJE: Jedna osoba bez glutena, jedna vegetarijanska.');
      expect(gas.outbox.find((m) => m.to === 'ana@primer.si')!.body).toContain('Alergije: Jedna osoba bez glutena');
    });

    it('nova kolona se sama dodaje u tabelu postavljenu starijom verzijom skripte', () => {
      res.data[0] = res.data[0].filter((h) => h !== 'Ishrana i alergije');
      res.data[0].push('Imena gostiju');
      expect(create(reservation({ diet: 'Vegansko', dietConsent: true }))).toMatchObject({ ok: true });
      expect(res.data[0].slice(-2)).toEqual(['Imena gostiju', 'Ishrana i alergije']);
      expect(res.data[1][res.data[0].indexOf('Ishrana i alergije')]).toBe('Vegansko');
    });

    it('šalje obaveštenje organizatoru sa svim podacima i linkom ka tabeli', () => {
      create(reservation());
      const admin = gas.outbox.find((m) => m.to === 'info@kcsretenje.si')!;
      expect(admin.subject).toBe('Nova rezervacija za Sretenjski bal — 27001');
      expect(admin.replyTo).toBe('ana@primer.si');
      for (const s of ['27001', 'Ana Anić', 'ana@primer.si', '+386 40 123 456', 'Svečana', 'ISHRANA I ALERGIJE: —', 'Faktura na firmu: NE', 'Sedimo sa porodicom Petrović.', 'Preporuka prijatelja', 'Jezik forme: sr', 'https://docs.google.com/spreadsheets/d/test#gid=123']) {
        expect(admin.body).toContain(s);
      }
    });

    it('potvrda gostu je na jeziku forme i sadrži broj i rok od 3 dana', () => {
      create(reservation());
      create(reservation({ locale: 'sl', email: 'sl@primer.si' }));
      create(reservation({ locale: 'en', email: 'en@primer.si', tickets: [{ ticketType: 'GALERIJA', count: 2 }] }));
      const sr = gas.outbox.find((m) => m.to === 'ana@primer.si')!;
      expect(sr.subject).toBe('Rezervacija 27001');
      expect(sr.body).toContain('Poštovani/a Ana Anić,');
      expect(sr.htmlBody).toContain('cid:sblogo');
      expect(Object.keys(sr.inlineImages as object)).toEqual(['sblogo']);
      expect(sr.body).toContain('Javićemo Vam se u roku od 3 dana sa detaljima za uplatu.');
      expect(sr.body).toContain('Gosti: Ana Anić');
      expect(sr.body).toContain('Napomena: Sedimo sa porodicom Petrović.');
      expect(sr.body).toContain('27001');
      expect(sr.replyTo).toBe('info@kcsretenje.si');
      expect(gas.outbox.find((m) => m.to === 'sl@primer.si')!.body).toContain('V 3 dneh Vam bomo poslali podatke za plačilo.');
      const en = gas.outbox.find((m) => m.to === 'en@primer.si')!;
      expect(en.body).toContain('We will contact you within 3 days with the payment details.');
      expect(en.body).toContain('Ticket type: Gallery');
    });

    it('studentska karta za galeriju: cena iz podešavanja, naziv u tabeli i uputstvo za ispravu u mejlu gostu', () => {
      create(reservation({ tickets: [{ ticketType: 'GALERIJA_STUDENT', count: 2 }] }));
      create(reservation({ locale: 'en', email: 'en@primer.si', tickets: [{ ticketType: 'GALERIJA_STUDENT', count: 1 }] }));
      create(reservation({ email: 'ob@primer.si', tickets: [{ ticketType: 'GALERIJA', count: 1 }] }));
      expect(cell(2, 'ticketType')).toBe('Galerija — studentska');
      expect(cell(2, 'amount')).toBe(126);
      const sr = gas.outbox.find((m) => m.to === 'ana@primer.si')!;
      expect(sr.body).toContain('Da biste kupili ulaznicu po studentskoj ceni, u roku od 24 sata');
      expect(sr.body).toContain('Tip ulaznice: Galerija — studentska');
      const en = gas.outbox.find((m) => m.to === 'en@primer.si')!;
      expect(en.body).toContain('Ticket type: Gallery — student');
      expect(en.body).toContain('within 24 hours and attach a photo of your valid student ID');
      expect(gas.outbox.find((m) => m.to === 'ob@primer.si')!.body).not.toContain('student');
    });

    it('potvrda rezervacije navodi sve goste i napomenu bez redova o gostima', () => {
      create(reservation({
        tickets: [{ ticketType: 'GALERIJA', count: 2 }],
        guests: [{ firstName: 'Maja', lastName: 'Anić', email: 'maja@primer.si', phone: '+386 41 222 333' }],
      }));
      const mail = gas.outbox.find((m) => m.to === 'ana@primer.si')!;
      expect(mail.body).toContain('Gosti:\nAna Anić\nMaja Anić');
      expect(mail.body).toContain('Napomena: Sedimo sa porodicom Petrović.');
      expect(mail.body).not.toContain('maja@primer.si');
      expect(mail.htmlBody).toContain('Ana Anić<br>Maja Anić');
    });

    it('mejlovi idu sa info@ kad je alias podešen u Gmailu, inače sa glavne adrese naloga', () => {
      create(reservation());
      expect(gas.outbox.every((m) => m.from === undefined && m.name === 'Sretenjski bal')).toBe(true);
      gas.outbox.length = 0;
      gas.aliases = ['Info@kcsretenje.si'];
      gas.get('senderAliasesCache_ = null'); // aliasi se čitaju jednom po izvršavanju skripte
      create(reservation());
      expect(gas.outbox.map((m) => m.from)).toEqual(['info@kcsretenje.si', 'info@kcsretenje.si']);
      expect(gas.outbox[0].replyTo).toBe('ana@primer.si'); // organizatoru: odgovor ide gostu
      expect(gas.outbox[1].replyTo).toBe('info@kcsretenje.si'); // gostu: odgovor ide organizaciji
    });

    it('obaveštenje poslato u sopstveno sanduče (info@ → info@) premešta se u Inbox kao nepročitano', () => {
      gas.aliases = ['info@kcsretenje.si'];
      gas.get('senderAliasesCache_ = null');
      create(reservation()); // ADMIN_EMAIL = info@kcsretenje.si
      expect(gas.inboxMoves).toEqual([
        ['moveToInbox', 'in:sent subject:"Nova rezervacija za Sretenjski bal — 27001" newer_than:1d'],
        ['markUnread', 'in:sent subject:"Nova rezervacija za Sretenjski bal — 27001" newer_than:1d'],
      ]);
      gas.inboxMoves.length = 0;
      setSetting('ADMIN_EMAIL', 'karte@primer.si'); // tuđe sanduče: ništa se ne premešta
      create(reservation({ email: 'drugi@primer.si' }));
      expect(gas.inboxMoves).toEqual([]);
    });

    it('HTML mejla ne izvršava unos korisnika', () => {
      create(reservation({ note: '<script>alert(1)</script> & "x"' }));
      const admin = gas.outbox.find((m) => m.to === 'info@kcsretenje.si')!;
      expect(admin.htmlBody).not.toContain('<script>');
    });

    it('ako mejl ne prođe, rezervacija ostaje sačuvana i uspešna', () => {
      gas.failMail = () => true;
      const out = create(reservation());
      expect(out).toMatchObject({ ok: true, reservationNumber: '27001', adminMailSent: false, guestMailSent: false });
      expect(res.data).toHaveLength(2);
      expect(cell(2, 'systemNote')).toContain('Obaveštenje organizatoru NIJE poslato');
    });

    it('potvrda gostu može da se isključi', () => {
      setSetting('GUEST_EMAILS', false);
      expect(create(reservation())).toMatchObject({ adminMailSent: true, guestMailSent: false });
      expect(gas.outbox.map((m) => m.to)).toEqual(['info@kcsretenje.si']);
    });

    it('jasna greška kad tab Rezervacije nije podešen', () => {
      gas.sheets.delete('Rezervacije');
      expect(create(reservation())).toEqual({ ok: false, code: 'SERVER_ERROR' });
    });
  });

  describe('zaštita (skripta je javna)', () => {
    it('bez ispravne Turnstile provere nema upisa', () => {
      expect(create(reservation(), '')).toEqual({ ok: false, code: 'CAPTCHA_FAILED' });
      expect(create(reservation(), 'lazni-token')).toEqual({ ok: false, code: 'CAPTCHA_FAILED' });
      expect(res.data).toHaveLength(1);
      expect(gas.outbox).toHaveLength(0);
    });

    it('koristi TURNSTILE_SECRET iz Svojstava skripte, a dok ga nema Cloudflareov probni ključ', () => {
      create(reservation());
      expect(gas.captchaCalls.at(-1)).toEqual(['ok-token', '1x0000000000000000000000000000000AA']);
      gas.props.set('TURNSTILE_SECRET', 'pravi-kljuc');
      create(reservation());
      expect(gas.captchaCalls.at(-1)).toEqual(['ok-token', 'pravi-kljuc']);
    });

    it('botovi: skriveno polje ili prebrzo slanje', () => {
      expect(create(reservation({ website: 'http://spam' }))).toEqual({ ok: false, code: 'REJECTED' });
      expect(create(reservation({ elapsedMs: 900 }))).toEqual({ ok: false, code: 'REJECTED' });
      expect(gas.captchaCalls).toHaveLength(0);
      expect(res.data).toHaveLength(1);
    });

    it('najviše 20 slanja u minuti za ceo sajt', () => {
      const results = Array.from({ length: 22 }, () => create(reservation()));
      expect(results.filter((r) => r.ok)).toHaveLength(20);
      expect(results.at(-1)).toEqual({ ok: false, code: 'BUSY' });
    });

    it('faktura: samo firme iz Slovenije i EU, poreski broj po državi', () => {
      const firm = (inv: object) => reservation({ invoice: { needed: true, companyName: 'Firma d.o.o.', companyAddress: 'Glavni trg 1, Maribor', ...inv } });
      expect(create(firm({ companyCountry: 'SI', taxId: 'SI12345678', vatPayer: true }))).toMatchObject({ ok: true });
      expect(cell(2, 'company')).toContain('Davčna številka: SI12345678');
      expect(cell(2, 'company')).not.toContain('DDV');
      expect(create(firm({ companyCountry: 'SI', taxId: '1234', vatPayer: false })).fields).toEqual(['invoice.taxId']);
      expect(create(firm({ companyCountry: 'SI', taxId: '12345678' }))).toMatchObject({ ok: true });
      expect(create(firm({ companyCountry: 'EU', taxId: 'HR12345678901' }))).toMatchObject({ ok: true });
      expect(create(firm({ companyCountry: 'EU', taxId: 'SI12345678' })).fields).toEqual(['invoice.taxId']);
      expect(create(firm({ companyCountry: 'OTHER', taxId: 'EIN 12-3456789' })).fields).toContain('invoice.companyCountry');
      expect(create(firm({ companyCountry: 'XX', taxId: '123' })).fields).toContain('invoice.companyCountry');
    });

    it('ishrana bez izričite saglasnosti i bez verzije politike privatnosti se ne prima', () => {
      expect(create(reservation({ diet: 'Bez glutena', dietConsent: false })).fields).toEqual(['dietConsent']);
      expect(create(reservation({ privacyPolicyVersion: '' })).fields).toEqual(['privacyPolicyVersion']);
      expect(create(reservation({ diet: 'Bez glutena', dietConsent: true }))).toMatchObject({ ok: true });
      expect(cell(2, 'consent')).toContain('ishrana: izričita saglasnost data');
    });

    it('stroga provera podataka', () => {
      expect(create(reservation({ phone: '+386' })).fields).toContain('phone');
      expect(create(reservation({ phone: 'zovi me' })).fields).toContain('phone');
      expect(create(reservation({ note: 'x'.repeat(2001) })).fields).toContain('note');
      expect(create(reservation({ diet: 'x'.repeat(1001) })).fields).toContain('diet');
      expect(create(reservation({ diet: 5 })).fields).toContain('diet');
      expect(create(reservation({ utm: ['a'] })).fields).toContain('utm');
      expect(create(reservation({ requestId: 'x' })).fields).toContain('requestId');
      expect(gas.captchaCalls).toHaveLength(0); // neispravni podaci ne troše proveru
    });
  });

  describe('kontakt forma', () => {
    it('upisuje poruku u tab Poruke i šalje je organizatoru; odgovor ide pošiljaocu', () => {
      expect(contact(message())).toEqual({ ok: true });
      const rows = gas.sheets.get('Poruke')!.data;
      expect(rows[0]).toEqual(gas.get('MESSAGE_HEADERS'));
      expect(rows[1].slice(1)).toEqual(['Marko', 'Marković', 'marko@primer.si', 'Partnerstvo i sponzorstvo', 'Zainteresovani smo za partnerstvo na balu.', 'DA']);
      const mail = gas.outbox[0];
      expect(mail.to).toBe('info@kcsretenje.si');
      expect(mail.replyTo).toBe('marko@primer.si');
      expect(mail.subject).toBe('Sajt · Partnerstvo i sponzorstvo · Marko Marković');
    });

    it('ako mejl ne prođe, poruka ostaje u tabeli i slanje je uspešno', () => {
      gas.failMail = () => true;
      expect(contact(message())).toEqual({ ok: true });
      expect(gas.sheets.get('Poruke')!.data[1].at(-1)).toBe('NE');
    });

    it('provera podataka, saglasnosti, botova i Turnstilea', () => {
      expect(contact(message({ message: 'kratko' })).fields).toEqual(['message']);
      expect(contact(message({ consent: false })).fields).toEqual(['consent']);
      expect(contact(message({ topic: 'NESTO' })).fields).toEqual(['topic']);
      expect(contact(message({ email: 'nije-mejl' })).fields).toEqual(['email']);
      expect(contact(message({ website: 'x' }))).toEqual({ ok: false, code: 'REJECTED' });
      expect(contact(message(), 'lazni')).toEqual({ ok: false, code: 'CAPTCHA_FAILED' });
      expect(gas.outbox).toHaveLength(0);
      expect(gas.sheets.has('Poruke')).toBe(false);
    });

    it('formule iz poruke ostaju običan tekst', () => {
      contact(message({ firstName: '=IMPORTXML("x")', message: '=HYPERLINK("http://zlo")  i još teksta' }));
      expect(gas.sheets.get('Poruke')!.data[1].some((c) => c instanceof Formula)).toBe(false);
    });
  });

  describe('Podesi tabelu', () => {
    it('prazna tabela: pravi tabove, kolone redom iz COL i podrazumevana podešavanja', () => {
      gas.sheets.clear();
      gas.props.clear();
      gas.ctx.setup();
      expect(gas.sheets.get('Rezervacije')!.data[0]).toEqual(H);
      expect(H.slice(0, 8)).toEqual(['Broj rezervacije', 'Status rezervacije', 'Ime i prezime kontakt osobe', 'Tip karte', 'Broj karata', 'Iznos za uplatu', 'Ishrana i alergije', 'Napomena']);
      const keys = gas.sheets.get('Podešavanja')!.data.map((r) => r[0]);
      expect(keys).toEqual(expect.arrayContaining(['BOOKING_OPEN', 'PRICE_GALERIJA', 'IBAN']));
      expect(keys).not.toContain('MAX_TICKETS');
      expect(gas.sheets.get('Statistika')!.data.length).toBeGreaterThan(10);
      const stats = gas.sheets.get('Statistika')!.data;
      const row = (label: string) => stats.find((r) => r[0] === label)!;
      const f = (label: string, col = 1) => { const v = row(label)?.[col]; return v instanceof Formula ? v.text : String(v ?? ''); };
      // Svaki tip karte u svom redu: kapacitet, plaćeno, čeka, zauzeto, slobodno, popunjenost, grafikon
      expect(f('Svečane', 1)).toContain('VLOOKUP("CAPACITY_SVECANA"');
      expect(f('Svečane', 5)).toContain('"<>ISTEKLO"');
      expect(f('Svečane', 5)).toContain('"<>OTKAZANO"');
      expect(f('Svečane', 3)).toContain('"ZVANICE"');
      expect(f('Svečane', 8)).toContain('SPARKLINE');
      // Samo karte u prodaji: svečane + galerija (dodatna mesta na galeriji se ne računaju)
      expect(f('Galerija', 1)).toContain('VLOOKUP("CAPACITY_GALERIJA"');
      expect(f('Galerija', 5)).not.toContain("'Gosti'");
      expect(stats.some((r) => String(r[0]).includes('dodatna mesta'))).toBe(false);
      expect(f('SVE KARTE U PRODAJI', 1)).toMatch(/^=B\d+ \+ B\d+$/);
      // Pregled: aktivne rezervacije ne broje istekle i otkazane
      const kpiRow = stats.findIndex((r) => r[0] === 'Aktivne rezervacije') + 1;
      const kpi = stats[kpiRow].map((v) => (v instanceof Formula ? v.text : String(v)));
      expect(kpi[0]).toContain('"<>ISTEKLO"');
      expect(kpi[0]).toContain('"<>OTKAZANO"');
      expect(kpi[5]).toMatch(/^=G\d+$/);
      expect(f('OTKAZANO', 4)).toContain('ne');
      expect(f('Gotovina', 2)).toContain('"Gotovina"');
      expect(f('Ušlo gostiju')).toContain("'Gosti'!M2:M");
      expect(f('Društvene mreže')).toContain('"<>OTKAZANO"');
      expect(keys).toContain('CAPACITY_SVECANA');
      expect(gas.props.has('API_SECRET')).toBe(false);
      expect(gas.sheets.get('Poruke')!.data[0]).toEqual(gas.get('MESSAGE_HEADERS'));
      expect(gas.props.get('SPREADSHEET_ID')).toBe('test-spreadsheet-id');
    });

    it('vraća polja za štikliranje u Podešavanjima i zadržava vrednost', () => {
      setSetting('BOOKING_OPEN', 'TRUE'); // kvačica izgubljena, u ćeliji ostao tekst
      setSetting('GUEST_EMAILS', '');
      gas.ctx.setup();
      const value = (key: string) => settings.data.find((r) => r[0] === key)![1];
      expect(value('BOOKING_OPEN')).toBe(true);
      expect(value('GUEST_EMAILS')).toBe(true); // prazno → podrazumevano
      expect(post({ action: 'status' })).toEqual({ ok: true, open: true });
      setSetting('BOOKING_OPEN', 'ne');
      gas.ctx.setup();
      expect(value('BOOKING_OPEN')).toBe(false);
    });

    it('postojeća tabela: kolone se preuređuju zajedno sa podacima, ništa se ne gubi', () => {
      // Stari raspored: obrnut redosled, stara kolona „Imena gostiju" i bez kolone za ishranu.
      const old = [...H].reverse().filter((h) => h !== 'Ishrana i alergije');
      old.splice(3, 0, 'Imena gostiju');
      res.data = [old];
      const row = old.map((h) => (h === 'Imena gostiju' ? 'Ana, Marko' : `vrednost: ${h}`));
      res.data.push([...row]);
      gas.ctx.setup();
      expect(res.data[0]).toEqual([...H, 'Imena gostiju']);
      H.forEach((h, i) => expect(res.data[1][i]).toBe(h === 'Ishrana i alergije' ? '' : `vrednost: ${h}`));
      expect(res.data[1][H.length]).toBe('Ana, Marko');
      // Posle preuređenja sve i dalje radi.
      expect(create(reservation({ diet: 'Vegansko', dietConsent: true }))).toMatchObject({ ok: true });
      expect(cell(3, 'diet')).toBe('Vegansko');
    });
  });

  describe('instrukcije za uplatu i potvrda uplate', () => {
    it('ne šalje instrukcije bez iznosa ili podataka za uplatu', () => {
      addRow({ number: '27001', status: 'NOVA', email: 'ana@primer.si', fullName: 'Ana', locale: 'sr', ticketType: 'Galerija', ticketCount: 2 });
      expect(() => gas.ctx.sendPaymentInstructionsFor_('27001')).toThrow(/Iznos za uplatu/);
      res.data[1][H.indexOf(COL.amount)] = 130;
      setSetting('IBAN', '');
      expect(() => gas.ctx.sendPaymentInstructionsFor_('27001')).toThrow(/PAYEE i IBAN/);
      expect(gas.outbox).toHaveLength(0);
    });

    it('privremene TODO vrednosti iz početnih podešavanja nikad ne idu gostu', () => {
      const defaults = Object.fromEntries(gas.get<[string, unknown][]>('SETTINGS'));
      for (const k of ['PAYEE', 'IBAN', 'BIC', 'BANK']) expect(String(defaults[k])).toContain('TODO');
      for (const k of ['PAYEE', 'IBAN', 'BIC', 'BANK']) setSetting(k, defaults[k]);
      const row = addRow({ number: '27001', status: 'NOVA', email: 'ana@primer.si', fullName: 'Ana', locale: 'sr', amount: 130 });
      expect(() => gas.ctx.sendPaymentInstructionsFor_('27001')).toThrow(/TODO za: PAYEE, IBAN, BIC, BANK/);
      setSetting('PAYEE', 'Kulturni centar Sretenje');
      setSetting('IBAN', 'SI56 1234');
      expect(() => gas.ctx.sendPaymentInstructionsFor_('27001')).toThrow(/TODO za: BIC, BANK/);
      expect(gas.outbox).toHaveLength(0);
      expect(cell(row, 'status')).toBe('NOVA');
      setSetting('BIC', '');
      setSetting('BANK', '');
      gas.ctx.sendPaymentInstructionsFor_('27001');
      expect(gas.outbox[0].body).not.toMatch(/todo/i);
    });

    it('podsetnik bez pravih podataka za uplatu izostavlja primaoca i IBAN', () => {
      setSetting('IBAN', 'TODO: SI56 0000');
      addRow({ number: '27001', status: 'ČEKA NA UPLATU', email: 'ana@primer.si', fullName: 'Ana', locale: 'sr', ticketType: 'Galerija', ticketCount: 2, instructionsAt: daysFromToday(-8), deadline: daysFromToday(-1) });
      gas.ctx.dailyCheck();
      const reminder = gas.outbox.find((m) => m.to === 'ana@primer.si')!;
      expect(reminder.body).not.toMatch(/todo|IBAN|Primalac|Iznos za uplatu/i);
      expect(reminder.body).toContain('Svrha uplate: Sretenjski bal 27001');
    });

    it('šalje instrukcije, upisuje rok od 7 dana i status ČEKA NA UPLATU', () => {
      const row = addRow({ number: '27001', status: 'NOVA', email: 'ana@primer.si', fullName: 'Ana', locale: 'sr', ticketType: 'Galerija', ticketCount: 2, amount: 130 });
      gas.ctx.sendPaymentInstructionsFor_('27001');
      const mail = gas.outbox[0];
      expect(mail.subject).toBe('Sretenjski bal — instrukcije za uplatu, rezervacija 27001');
      expect(mail.body).toContain('Iznos za uplatu: 130,00 EUR');
      expect(mail.body).toContain('Svrha uplate: Sretenjski bal 27001');
      expect(mail.body).toContain('IBAN: SI56 0000 0000 0000 000');
      expect(cell(row, 'status')).toBe('ČEKA NA UPLATU');
      expect(cell(row, 'instructionsAt')).toBeInstanceOf(Date);
      const deadline = cell(row, 'deadline') as Date;
      const expected = daysFromToday(7);
      expect([deadline.getFullYear(), deadline.getMonth(), deadline.getDate()]).toEqual([expected.getFullYear(), expected.getMonth(), expected.getDate()]);
    });

    it('instrukcije za uplatu imaju UPN QR kod i referencu kad je račun slovenački', () => {
      setSetting('PAYEE', 'Kulturni centar Sretenje, Zagrebška cesta 20, 2000 Maribor');
      setSetting('IBAN', 'SI56 0310 0100 1234 567');
      addRow({ number: '27001', status: 'NOVA', email: 'ana@primer.si', fullName: 'Ana Anić', amount: 280, locale: 'sr', ticketType: 'Svečana', ticketCount: 2 });
      gas.ctx.sendPaymentInstructionsFor_('27001');
      const mail = gas.outbox[0];
      expect(Object.keys(mail.inlineImages!).sort()).toEqual(['sblogo', 'upnqr']);
      expect((mail.inlineImages!.upnqr as { type: string }).type).toBe('image/gif');
      expect(mail.htmlBody).toContain('cid:upnqr');
      expect(mail.body).toContain('Referenca primaoca: SI00 27001');
      expect(mail.body).toContain('Plaćanje QR kodom');
    });

    it('UPN QR sadržaj po standardu ZBS (polja, iznos u centima, kontrolna suma)', () => {
      const text = gas.ctx.upnText_({
        payerName: 'Nikola Đorđević', amount: 280, purpose: 'Sretenjski bal 27006', dueDate: '14.11.2026',
        iban: 'SI56031001001234567', reference: 'SI0027006',
        payee: { name: 'Kulturni centar Sretenje', street: 'Zagrebška cesta 20', city: '2000 Maribor' },
      });
      const lines = text.split('\n');
      expect(lines).toHaveLength(21);
      expect(lines.slice(0, 19)).toEqual(['UPNQR', '', '', '', '', 'Nikola Đorđević', '', '', '00000028000', '', '', 'OTHR', 'Sretenjski bal 27006',
        '14.11.2026', 'SI56031001001234567', 'SI0027006', 'Kulturni centar Sretenje', 'Zagrebška cesta 20', '2000 Maribor']);
      expect(Number(lines[19])).toBe(lines.slice(0, 19).join('').length + 19);
      expect(gas.ctx.iso88592Bytes_('ČčŠšŽžĆćĐđ')).toEqual([0xc8, 0xe8, 0xa9, 0xb9, 0xae, 0xbe, 0xc6, 0xe6, 0xd0, 0xf0]);
    });

    it('bez UPN QR koda kad račun nije slovenački ili nedostaje mesto primaoca', () => {
      setSetting('IBAN', 'AT61 1904 3002 3457 3201');
      addRow({ number: '27001', status: 'NOVA', email: 'ana@primer.si', fullName: 'Ana', amount: 70, locale: 'sr' });
      gas.ctx.sendPaymentInstructionsFor_('27001');
      expect(Object.keys(gas.outbox[0].inlineImages!)).toEqual(['sblogo']);
      expect(gas.outbox[0].body).not.toContain('Referenca primaoca');
      expect(gas.ctx.upnPayee_('Kulturni centar Sretenje')).toBeNull();
    });

    it('ne šalje instrukcije za plaćene, istekle i otkazane', () => {
      const rows = { '27001': 'PLAĆENO', '27002': 'ISTEKLO', '27003': 'OTKAZANO' };
      for (const [number, status] of Object.entries(rows)) addRow({ number, status, email: 'a@b.si', amount: 100 });
      for (const n of Object.keys(rows)) expect(() => gas.ctx.sendPaymentInstructionsFor_(n)).toThrow(/ne šalju/);
      addRow({ number: '27004', status: 'NOVA', email: 'a@b.si', amount: 100, paidAt: new Date() });
      expect(() => gas.ctx.sendPaymentInstructionsFor_('27004')).toThrow(/Datum evidentirane uplate" već postoji datum/);
      expect(gas.outbox).toHaveLength(0);
    });

    it('potvrda uplate samo za PLAĆENO i samo jednom', () => {
      const row = addRow({ number: '27001', status: 'ČEKA NA UPLATU', email: 'ana@primer.si', fullName: 'Ana', locale: 'sl', ticketType: 'Galerija', ticketCount: 2 });
      expect(() => gas.ctx.sendPaymentConfirmationFor_('27001')).toThrow(/PLAĆENO/);
      res.data[row - 1][H.indexOf(COL.status)] = 'PLAĆENO';
      gas.ctx.sendPaymentConfirmationFor_('27001');
      expect(gas.outbox).toHaveLength(1);
      expect(gas.outbox[0].subject).toBe('Vaše vstopnice za prvi Sretenjski bal — rezervacija 27001');
      expect(cell(row, 'paymentConfirmedAt')).toBeInstanceOf(Date);
      expect(cell(row, 'paidAt')).toBeInstanceOf(Date);
      expect(() => gas.ctx.sendPaymentConfirmationFor_('27001')).toThrow(/već poslata/);
      expect(gas.outbox).toHaveLength(1);
    });

    describe('tab Gosti, ulaznice i skeniranje na ulazu', () => {
      const guests = () => gas.sheets.get('Gosti')!.data;
      const G = () => gas.get<Record<string, number>>('G');
      const paid = (overrides: Record<string, unknown> = {}) =>
        addRow({
          number: '27006', status: 'PLAĆENO', email: 'antonela@primer.si', phone: '+386 40 111 222', fullName: 'Antonela Parović', locale: 'sr',
          ticketType: 'Galerija', ticketCount: 3, source: 'Preporuka prijatelja',
          note: 'Gost 2: Maja Anić, maja@primer.si, +386 41 222 333\nSedimo zajedno.',
          ...overrides,
        });
      const scan = (code: unknown, pin = '482913') => post({ action: 'checkin', pin, code, device: 'Ulaz 1' });
      const codeOf = (row: number) => String(guests()[row][G().code]);

      beforeEach(() => setSetting('SCANNER_PIN', '482913'));

      it('nova rezervacija upisuje po jedan red za svakog gosta, sa zajedničkim podacima i statusom iz taba Rezervacije', () => {
        create(reservation({
          firstName: 'Ana', lastName: 'Anić',
          tickets: [{ ticketType: 'GALERIJA', count: 2 }],
          guests: [{ firstName: 'Maja', lastName: 'Marić', email: 'MAJA@primer.si', phone: '+386 41 222 333' }],
          diet: 'Maja — bez glutena', dietConsent: true,
        }));
        const g = guests();
        expect(g[0]).toEqual(gas.get<string[]>('GUEST_HEADERS'));
        expect(g.slice(1).map((r) => r.slice(0, 6))).toEqual([
          ['27001', 'Nosilac', 'Ana', 'Anić', 'ana@primer.si', '+386 40 123 456'],
          ['27001', 'Gost 2', 'Maja', 'Marić', 'maja@primer.si', '+386 41 222 333'],
        ]);
        for (const row of g.slice(1)) {
          expect(row.slice(7, 11)).toEqual(['Galerija', 'Preporuka prijatelja', 'Maja — bez glutena', 'Sedimo sa porodicom Petrović.']);
          expect((row[G().status] as Formula).text).toContain('MATCH("Status rezervacije"');
        }
        expect((g[2][G().status] as Formula).text).toContain('$A3');
      });

      it('stari tab Gosti dobija kolone „Funkcija / firma", „Komentar" i „Dodatno mesto (galerija)" na kraju, bez diranja postojećih', () => {
        const old = new FakeSheet('Gosti');
        const headers = gas.get<string[]>('GUEST_HEADERS');
        old.data.push(headers.slice(0, 14));
        old.data.push(['27005', 'Nosilac', 'Ana', 'Anić', 'ana@primer.si', '', '', 'Svečana', '', '', '', '', '', '']);
        gas.sheets.set('Gosti', old);
        gas.ctx.guestsSheet_();
        expect(guests()[0]).toEqual(headers);
        expect(headers.slice(-3)).toEqual(['Funkcija / firma', 'Komentar', 'Dodatno mesto (galerija)']);
        expect(guests()[1].slice(0, 4)).toEqual(['27005', 'Nosilac', 'Ana', 'Anić']);
      });

      it('uz potvrdu uplate šalje po jedan QR kod za svakog gosta i upisuje kod u red gosta', () => {
        paid();
        gas.ctx.sendPaymentConfirmationFor_('27006');
        const mail = gas.outbox[0];
        expect(mail.subject).toBe('Vaše ulaznice za prvi Sretenjski bal — rezervacija 27006');
        expect(Object.keys(mail.inlineImages!).sort()).toEqual(['qr1', 'qr2', 'qr3', 'sblogo']);
        expect((mail.inlineImages!.qr1 as { type: string }).type).toBe('image/gif');
        expect(mail.body).toContain('Ulaznica 1 od 3 — Antonela Parović (Galerija)');
        expect(mail.body).toContain('Ulaznica 2 od 3 — Maja Anić (Galerija)');
        expect(mail.body).toContain('Ulaznica 3 od 3 — Gost 3 · Antonela Parović (Galerija)');
        expect(mail.body).not.toContain('ulaznice#');
        expect(mail.body).not.toContain('odgovorite na ovaj mejl');
        // Stara rezervacija bez redova u tabu Gosti: dopunjena iz taba Rezervacije, a treći gost dodat kao „Gost 3".
        expect(guests().slice(1).map((r) => r.slice(0, 6))).toEqual([
          ['27006', 'Nosilac', 'Antonela', 'Parović', 'antonela@primer.si', '+386 40 111 222'],
          ['27006', 'Gost 2', 'Maja', 'Anić', 'maja@primer.si', '+386 41 222 333'],
          ['27006', 'Gost 3', 'Gost 3', '', '', ''],
        ]);
        expect(codeOf(1)).toMatch(/^27006-1-[0-9A-HJKMNP-TV-Z]{8}$/);
        expect(codeOf(3)).toMatch(/^27006-3-/);
      });

      it('potvrda o uplati: organizator iz registra, stavke po cenama, datum uplate i način plaćanja', () => {
        const settings = gas.ctx.readSettings_();
        const r = { number: '27006', fullName: 'Ana Petrović', email: 'ana@primer.si', ticketCount: 2, amount: 280, paymentMethod: 'Na račun', company: '' };
        const tickets = [{ type: 'Svečana' }, { type: 'Svečana' }];
        const paidAt = new Date('2026-11-04T10:00:00Z');
        const now = new Date('2026-11-05T10:00:00Z');
        const d = gas.ctx.paymentReceiptData_(r, settings, 'sr', paidAt, tickets, now);
        expect(d.L.title).toBe('Potvrda o uplati');
        expect(d.L.org).toEqual(['Zagrebška cesta 20, 2000 Maribor, Slovenija', 'Matični broj: 2949903000', 'Poreski broj: 41959787', 'Nije obveznik PDV-a']);
        expect(d.number).toBe('27006');
        expect(d.payer).toEqual({ name: 'Ana Petrović', lines: ['ana@primer.si'] });
        expect(d.lines).toEqual([{ desc: 'Svečana ulaznica — Sretenjski bal, 13. februar 2027.', qty: '2', unit: '140,00 EUR', sum: '280,00 EUR' }]);
        expect(d.total).toBe('280,00 EUR');
        expect(d.info).toEqual([
          ['Broj rezervacije', '27006'], ['Datum uplate', '4. 11. 2026.'], ['Način plaćanja', 'Na račun'],
          ['Račun primaoca', settings.iban], ['Datum izdavanja potvrde', '5. 11. 2026.'],
        ]);
        expect(d.fileName).toBe('Potvrda o uplati 27006.pdf');
      });

      it('potvrda o uplati: firma kao uplatilac, gotovina bez računa, iznos drugačiji od cena, slovenački', () => {
        const settings = gas.ctx.readSettings_();
        const r = {
          number: '27007', fullName: 'Marko Novak', email: 'marko@primer.si', ticketCount: 3, amount: 200, paymentMethod: 'Gotovina',
          company: 'Naziv: Primer d.o.o.\nSedež: Glavna 1, Ljubljana\nDržava: Slovenija\nDavčna številka: SI12345678',
        };
        const tickets = [{ type: 'Svečana' }, { type: 'Galerija' }, { type: 'Galerija' }];
        const d = gas.ctx.paymentReceiptData_(r, settings, 'sl', new Date('2026-11-04T10:00:00Z'), tickets, new Date('2026-11-05T10:00:00Z'));
        expect(d.payer).toEqual({
          name: 'Primer d.o.o.',
          lines: ['Glavna 1, Ljubljana', 'Slovenija', 'Davčna številka: SI12345678', 'Kontakt: Marko Novak', 'marko@primer.si'],
        });
        expect(d.lines).toEqual([{ desc: 'Vstopnice — Sretenjski bal, 13. februar 2027', qty: '3', unit: '', sum: '200,00 EUR' }]);
        expect(d.info.map((x: string[]) => x[0])).toEqual(['Številka rezervacije', 'Datum plačila', 'Način plačila', 'Datum izdaje potrdila']);
        expect(d.info[2][1]).toBe('Gotovina');
        expect(d.L.org[3]).toBe('Ni zavezanec za DDV');
      });

      it('potvrda uplate: ako potvrda o uplati (PDF) ne uspe, mejl ipak odlazi i javlja grešku', () => {
        paid({ amount: 210, paymentMethod: 'Na račun' });
        const res = gas.ctx.sendPaymentConfirmationFor_('27006');
        expect(gas.outbox).toHaveLength(1);
        expect(res.receipt).toBe(false);
        expect(res.receiptError).toBeTruthy();
        expect(gas.outbox[0].body).not.toContain('potvrda o uplati');
      });

      it('zvanice: rezervacija bez forme i uplate — broj, ZVANICE, redovi „Gost 1…8" sa kodovima; ulaznice na mejl organizatora; važe na ulazu', () => {
        setSetting('ADMIN_EMAIL', 'info@kcsretenje.si');
        const r = gas.ctx.addInvitedReservation_({ label: 'Specijalne zvanice — sto 1', type: 'SVECANA', count: '8' });
        expect(r.number).toBe('27001');
        const row = res.data.findIndex((x) => x[H.indexOf(COL.number)] === '27001') + 1;
        expect(cell(row, 'status')).toBe('ZVANICE');
        expect(cell(row, 'ticketType')).toBe('Svečana');
        expect(cell(row, 'ticketCount')).toBe(8);
        expect(cell(row, 'email')).toBe('info@kcsretenje.si');
        const g = guests().slice(1).filter((x) => x[G().number] === '27001');
        expect(g).toHaveLength(8);
        expect(g.map((x) => x[G().first])).toEqual(['Gost 1', 'Gost 2', 'Gost 3', 'Gost 4', 'Gost 5', 'Gost 6', 'Gost 7', 'Gost 8']);
        expect(g.every((x) => String(x[G().code]).length > 5)).toBe(true);

        // bez instrukcija, podsetnika i isteka
        expect(gas.ctx.instructionsBlocker_(gas.ctx.rowToObj_(gas.ctx.openTable_(), res.data[row - 1]), gas.ctx.readSettings_())).toMatch(/ZVANICE/);
        expect(gas.ctx.dailyCheck().reminded).toHaveLength(0);

        // ulaznice: mejl organizatoru, bez potvrde o uplati, bez datuma uplate
        const sent = gas.ctx.sendPaymentConfirmationFor_('27001');
        expect(sent.receipt).toBe(false);
        expect(gas.outbox.at(-1)!.to).toBe('info@kcsretenje.si');
        expect(gas.outbox.at(-1)!.body).toContain('ulaznice za specijalne zvanice (bez uplate)');
        expect(gas.outbox.at(-1)!.body).not.toContain('uplata za Vašu rezervaciju evidentirana');
        expect(cell(row, 'paidAt')).toBe('');

        // na ulazu važi
        const code = String(g[0][G().code]);
        expect(scan(code)).toMatchObject({ ok: true, result: 'OK', number: '27001' });
        expect(() => gas.ctx.addInvitedReservation_({ count: '0' })).toThrow(/Broj karata/);
      });

      it('zvanice sa mejlom gosta (npr. giveaway): karte idu gostu, bez pomena uplate i bez potvrde čak i kad je upisano „Na račun"', () => {
        setSetting('ADMIN_EMAIL', 'info@kcsretenje.si');
        gas.ctx.addInvitedReservation_({ label: 'Giveaway', type: 'GALERIJA', count: '2', email: 'gost@example.com' });
        gas.ctx.updateReservation_('27001', () => ({ amount: 140, paymentMethod: 'Na račun' }));
        const sent = gas.ctx.sendPaymentConfirmationFor_('27001');
        expect(sent.receipt).toBe(false);
        const mail = gas.outbox.at(-1)!;
        expect(mail.to).toBe('gost@example.com');
        expect(mail.body).toContain('Sa zadovoljstvom Vam šaljemo ulaznice');
        expect(mail.body).not.toContain('specijalne zvanice');
        expect(mail.body).not.toMatch(/uplat/i);
      });

      describe('potvrda o uplati: samo za uplatu na račun, uvek na slovenačkom', () => {
        const spyReceipt = () => {
          const calls: unknown[][] = [];
          gas.ctx.paymentReceiptPdf_ = (...args: unknown[]) => {
            calls.push(args);
            return { getName: () => 'Potrdilo o placilu 27006.pdf' };
          };
          return calls;
        };

        it.each(['sr', 'en', 'sl'])('uplata na račun, jezik rezervacije %s → potvrda na slovenačkom', (locale) => {
          const calls = spyReceipt();
          paid({ amount: 210, paymentMethod: 'Na račun', locale });
          const res = gas.ctx.sendPaymentConfirmationFor_('27006');
          expect(calls).toHaveLength(1);
          expect(calls[0][2]).toBe('sl');
          expect(res.receipt).toBe(true);
        });

        it('gotovina → nema potvrde o uplati, a mejl sa ulaznicama ipak odlazi', () => {
          const calls = spyReceipt();
          paid({ amount: 210, paymentMethod: 'Gotovina' });
          const res = gas.ctx.sendPaymentConfirmationFor_('27006');
          expect(calls).toHaveLength(0);
          expect(gas.outbox).toHaveLength(1);
          expect(res.receipt).toBe(false);
          expect(res.receiptError).toBe('');
          expect(gas.outbox[0].body).not.toContain('potvrda o uplati');
          expect(gas.ctx.receiptSkipReason_({ amount: 210, paymentMethod: 'Gotovina' })).toBe('plaćeno je u gotovini.');
        });

        it('bez upisanog načina plaćanja → nema potvrde', () => {
          const calls = spyReceipt();
          paid({ amount: 210, paymentMethod: '' });
          gas.ctx.sendPaymentConfirmationFor_('27006');
          expect(calls).toHaveLength(0);
        });
      });

      describe('račun za firmu (Faktura na firmu = DA) i čuvanje na Drajvu', () => {
        const company = 'Naziv: Vzorec d.o.o.\nSedež: Slovenska ulica 1, 1000 Ljubljana\nDržava: Slovenija\nDavčna številka: SI12345678';
        const spyDocs = () => {
          const calls = { invoice: [] as unknown[][], receipt: [] as unknown[][], saved: [] as string[] };
          const blob = (name: string) => ({ getName: () => name, copyBlob: () => blob(name) });
          gas.ctx.invoicePdf_ = (...args: unknown[]) => { calls.invoice.push(args); return blob('Racun ' + args[4] + '.pdf'); };
          gas.ctx.paymentReceiptPdf_ = (...args: unknown[]) => { calls.receipt.push(args); return blob('Potrdilo.pdf'); };
          gas.ctx.documentsFolder_ = (kind: string) => ({
            createFile: () => {
              const id = 'FILE' + kind.toUpperCase() + 'x'.repeat(20) + calls.saved.length;
              const file = { setName: (n: string) => { calls.saved.push(kind + ':' + n); return file; }, getUrl: () => 'https://drive.google.com/file/d/' + id + '/view' };
              return file;
            },
          });
          return calls;
        };

        it('firma + uplata na račun → račun sa brojem GODINA-001, upisan u tabelu, sačuvan na Drajv; sledeći dobija 002', () => {
          const calls = spyDocs();
          const row = paid({ amount: 210, paymentMethod: 'Na račun', invoice: 'DA', company, locale: 'en' });
          const res = gas.ctx.sendPaymentConfirmationFor_('27006');
          const year = String(new Date().getFullYear());
          expect(calls.receipt).toHaveLength(0);
          expect(calls.invoice).toHaveLength(1);
          expect(res.documentKind).toBe('invoice');
          expect(res.invoiceNumber).toBe(year + '-001');
          expect(cellAt(row, 'invoiceNumber')).toBe(year + '-001');
          expect(String(cellAt(row, 'document'))).toMatch(/^https:\/\/drive\.google\.com\/file\/d\//);
          expect(calls.saved[0]).toBe('invoice:Račun ' + year + '-001 — Vzorec d.o.o. (rezervacija 27006).pdf');
          expect(gas.outbox[0].body).toContain('An invoice issued to your company is also attached.');
          expect(gas.outbox[0].attachments!.map((a) => (a as { getName: () => string }).getName())).toContain('Racun ' + year + '-001.pdf');

          paid({ number: '27007', amount: 140, paymentMethod: 'Na račun', invoice: 'DA', company });
          expect(gas.ctx.sendPaymentConfirmationFor_('27007').invoiceNumber).toBe(year + '-002');
        });

        it('ponovno slanje koristi isti dokument sa Drajva — broj računa se ne troši ponovo', () => {
          const calls = spyDocs();
          const files: Record<string, unknown> = {};
          gas.ctx.DriveApp = { getFileById: (id: string) => files[id] ?? (files[id] = { isTrashed: () => false, getBlob: () => ({ getName: () => 'Racun.pdf' }), getUrl: () => 'u' }) };
          const row = paid({ amount: 210, paymentMethod: 'Na račun', invoice: 'DA', company });
          gas.ctx.sendPaymentConfirmationFor_('27006');
          setCellAt(row, 'paymentConfirmedAt', '');
          const res = gas.ctx.sendPaymentConfirmationFor_('27006');
          expect(calls.invoice).toHaveLength(1);
          expect(res.invoiceNumber).toBe(String(new Date().getFullYear()) + '-001');
        });

        it('INVOICE_START: prvi broj u godini iz Podešavanja', () => {
          spyDocs();
          setSetting('INVOICE_START', 15);
          paid({ amount: 210, paymentMethod: 'Na račun', invoice: 'DA', company });
          expect(gas.ctx.sendPaymentConfirmationFor_('27006').invoiceNumber).toBe(String(new Date().getFullYear()) + '-015');
        });

        it('fizičko lice → potvrda o uplati sačuvana na Drajv; firma u gotovini → ni račun ni potvrda', () => {
          const calls = spyDocs();
          const row = paid({ amount: 210, paymentMethod: 'Na račun' });
          const res = gas.ctx.sendPaymentConfirmationFor_('27006');
          expect(res.documentKind).toBe('receipt');
          expect(calls.saved[0]).toBe('receipt:Potrdilo o plačilu 27006 — Antonela Parović.pdf');
          expect(cellAt(row, 'invoiceNumber')).toBe('');

          paid({ number: '27007', amount: 140, paymentMethod: 'Gotovina', invoice: 'DA', company });
          const cash = gas.ctx.sendPaymentConfirmationFor_('27007');
          expect(cash.receipt).toBe(false);
          expect(calls.invoice).toHaveLength(0);
        });

        it('naknadno samo potvrda: kad je način plaćanja bio prazan, posle upisa „Na račun" ide samo potvrda, bez ulaznica', () => {
          const calls = spyDocs();
          const row = paid({ amount: 210, paymentMethod: '', locale: 'sl' });
          gas.ctx.sendPaymentConfirmationFor_('27006');
          expect(calls.receipt).toHaveLength(0);
          expect(() => gas.ctx.sendDocumentOnlyFor_('27006')).toThrow(/način plaćanja nije upisan/);
          setCellAt(row, 'paymentMethod', 'Na račun');
          const doc = gas.ctx.sendDocumentOnlyFor_('27006');
          expect(doc.kind).toBe('receipt');
          const mail = gas.outbox.at(-1)!;
          expect(mail.subject).toBe('Sretenjski bal — potrdilo o plačilu, rezervacija 27006');
          expect(mail.attachments).toHaveLength(1);
          expect(mail.body).toContain('Vstopnice smo Vam posredovali v prejšnjem sporočilu.');
          expect(mail.body).not.toContain('veljajo');
          expect(String(cellAt(row, 'document'))).toContain('drive.google.com');
          expect(String(cellAt(row, 'systemNote'))).toContain('poslat(a) naknadno');
        });

        it('sadržaj računa: kupec, datumi, stavke, PDV napomena', () => {
          const settings = gas.ctx.readSettings_();
          const r = { number: '27006', fullName: 'Ana Novak', ticketCount: 3, amount: 350, paymentMethod: 'Na račun', invoice: 'DA', company };
          const tickets = [{ type: 'Svečana' }, { type: 'Svečana' }, { type: 'Galerija' }];
          const d = gas.ctx.invoiceData_(r, settings, new Date('2027-01-18T10:00:00Z'), tickets, '2027-001', new Date('2027-01-20T10:00:00Z'));
          expect(d.buyerName).toBe('Vzorec d.o.o.');
          expect(d.buyer).toEqual(['Slovenska ulica 1, 1000 Ljubljana', 'Slovenija', 'Davčna številka: SI12345678', 'Kontaktna oseba: Ana Novak']);
          expect(d.info).toEqual([
            ['Datum izdaje', '20. 1. 2027'], ['Kraj izdaje', 'Maribor'], ['Datum opravljene storitve', '13. 2. 2027'],
            ['Datum plačila', '18. 1. 2027'], ['Način plačila', 'nakazilo na TRR'], ['Rezervacija št.', '27006'],
          ]);
          expect(d.lines).toEqual([
            { desc: 'Svečana vstopnica — Sretenjski bal, 13. februar 2027', qty: '2', unit: '140,00 EUR', sum: '280,00 EUR' },
            { desc: 'Vstopnica za galerijo — Sretenjski bal, 13. februar 2027', qty: '1', unit: '70,00 EUR', sum: '70,00 EUR' },
          ]);
          expect(d.total).toBe('350,00 EUR');
          expect(() => gas.ctx.invoiceData_({ ...r, company: '' }, settings, new Date(), tickets, '2027-001')).toThrow(/nema naziva firme/);
        });
      });

      it('ispravka imena u tabu Gosti ide na ulaznicu; ponovno slanje ne pravi nove redove i daje iste kodove', () => {
        const row = paid({ locale: 'en' });
        gas.ctx.sendPaymentConfirmationFor_('27006');
        const first = codeOf(3);
        guests()[3][G().first] = 'Marko';
        guests()[3][G().last] = 'Marković';
        res.data[row - 1][H.indexOf(COL.paymentConfirmedAt)] = '';
        gas.ctx.sendPaymentConfirmationFor_('27006');
        expect(guests()).toHaveLength(4);
        expect(codeOf(3)).toBe(first);
        expect(gas.outbox[1].body).toContain('Ticket 3 of 3 — Marko Marković (Gallery)');
      });

      it('na ulazu: prvi put propušta, drugi put javlja da je ulaznica iskorišćena', () => {
        paid();
        gas.ctx.sendPaymentConfirmationFor_('27006');
        const code = codeOf(2);
        const first = scan('SB:' + code);
        expect(first).toMatchObject({ ok: true, result: 'OK', name: 'Maja Anić', type: 'Galerija', number: '27006', index: 2, stats: { entered: 1, total: 3 } });
        expect(guests()[2][G().enteredAt]).toBeInstanceOf(Date);
        expect(guests()[2][G().scannedBy]).toBe('Ulaz 1');
        const second = scan(code.toLowerCase());
        expect(second).toMatchObject({ ok: true, result: 'USED', name: 'Maja Anić', scannedBy: 'Ulaz 1' });
        expect(second.enteredAt).toMatch(/^\d\d:\d\d$/);
      });

      it('odbija prepravljen ili izmišljen kod, neizdatu ulaznicu i neplaćenu rezervaciju', () => {
        const row = paid();
        gas.ctx.sendPaymentConfirmationFor_('27006');
        const code = codeOf(1);
        const forged = code.slice(0, -1) + (code.endsWith('A') ? 'B' : 'A');
        expect(scan(forged).result).toBe('INVALID');
        expect(scan('27006-9-AAAAAAAA').result).toBe('INVALID');
        expect(scan('https://primer.si').result).toBe('INVALID');
        expect(scan(gas.ctx.ticketCode_('27006', 4)).result).toBe('UNKNOWN');
        res.data[row - 1][H.indexOf(COL.status)] = 'OTKAZANO';
        expect(scan(code)).toMatchObject({ result: 'NOT_PAID', status: 'OTKAZANO' });
        expect(guests()[1][G().enteredAt]).toBe('');
      });

      it('PIN: bez PIN-a skeniranje je isključeno, pogrešan PIN se odbija, a posle mnogo pokušaja zaključava', () => {
        setSetting('SCANNER_PIN', '');
        expect(scan(null)).toEqual({ ok: false, code: 'SCANNER_OFF' });
        setSetting('SCANNER_PIN', '482913');
        expect(scan(null)).toEqual({ ok: true, stats: { entered: 0, total: 0 } });
        for (let i = 0; i < 15; i++) expect(scan(null, '000000')).toEqual({ ok: false, code: 'BAD_PIN' });
        expect(scan(null)).toEqual({ ok: false, code: 'LOCKED' });
      });
    });

    it('pronalazi pravi red i kad je tabela u međuvremenu sortirana', () => {
      addRow({ number: '27001', status: 'PLAĆENO', email: 'a@primer.si', fullName: 'A', locale: 'sr' });
      addRow({ number: '27002', status: 'PLAĆENO', email: 'b@primer.si', fullName: 'B', locale: 'sr' });
      res.data.splice(1, 2, res.data[2], res.data[1]); // 27002 je sada iznad 27001
      gas.ctx.sendPaymentConfirmationFor_('27001');
      expect(gas.outbox[0].to).toBe('a@primer.si');
      expect(cell(3, 'number')).toBe('27001');
      expect(cell(3, 'paymentConfirmedAt')).toBeInstanceOf(Date);
      expect(cell(2, 'paymentConfirmedAt')).toBe('');
    });
  });

  describe('dnevna provera rokova', () => {
    const base = { email: 'gost@primer.si', fullName: 'Gost', locale: 'sr', ticketType: 'Svečana', ticketCount: 2, amount: 150 };

    it('podsetnik posle roka, isticanje posle perioda tolerancije, ništa za ostale', () => {
      const due = addRow({ ...base, number: '27001', status: 'ČEKA NA UPLATU', instructionsAt: daysFromToday(-8), deadline: daysFromToday(-1) });
      const today = addRow({ ...base, number: '27002', status: 'ČEKA NA UPLATU', instructionsAt: daysFromToday(-7), deadline: daysFromToday(0) });
      const noInstr = addRow({ ...base, number: '27003', status: 'ČEKA NA UPLATU', deadline: daysFromToday(-5) });
      const paid = addRow({ ...base, number: '27004', status: 'PLAĆENO', instructionsAt: daysFromToday(-10), deadline: daysFromToday(-3) });
      const cancelled = addRow({ ...base, number: '27005', status: 'OTKAZANO', instructionsAt: daysFromToday(-10), deadline: daysFromToday(-3) });
      const paidNoStatus = addRow({ ...base, number: '27006', status: 'ČEKA NA UPLATU', instructionsAt: daysFromToday(-10), deadline: daysFromToday(-3), paidAt: daysFromToday(-1) });
      const expire = addRow({ ...base, number: '27007', status: 'PODSETNIK POSLAT', instructionsAt: daysFromToday(-12), deadline: daysFromToday(-4), reminderAt: daysFromToday(-3) });
      const graceLeft = addRow({ ...base, number: '27008', status: 'PODSETNIK POSLAT', instructionsAt: daysFromToday(-11), deadline: daysFromToday(-3), reminderAt: daysFromToday(-2) });
      const remindedNoDate = addRow({ ...base, number: '27009', status: 'PODSETNIK POSLAT', deadline: daysFromToday(-9) });
      const textDeadline = addRow({ ...base, number: '27010', status: 'ČEKA NA UPLATU', instructionsAt: '01.01.2020', deadline: '02.01.2020' });

      const report = gas.ctx.dailyCheck();

      expect([...report.reminded]).toEqual(['27001', '27010']);
      expect([...report.expired]).toEqual(['27007']);
      expect(report.problems.join('\n')).toContain('27003');
      expect(report.problems.join('\n')).toContain('27009');

      expect(cell(due, 'status')).toBe('PODSETNIK POSLAT');
      expect(cell(due, 'reminderAt')).toBeInstanceOf(Date);
      expect(cell(textDeadline, 'status')).toBe('PODSETNIK POSLAT');
      expect(cell(expire, 'status')).toBe('ISTEKLO');
      expect(cell(expire, 'closedAt')).toBeInstanceOf(Date);
      expect(cell(today, 'status')).toBe('ČEKA NA UPLATU');
      expect(cell(noInstr, 'status')).toBe('ČEKA NA UPLATU');
      expect(cell(paid, 'status')).toBe('PLAĆENO');
      expect(cell(cancelled, 'status')).toBe('OTKAZANO');
      expect(cell(paidNoStatus, 'status')).toBe('ČEKA NA UPLATU');
      expect(cell(graceLeft, 'status')).toBe('PODSETNIK POSLAT');
      expect(cell(remindedNoDate, 'status')).toBe('PODSETNIK POSLAT');

      const reminders = gas.outbox.filter((m) => m.subject.includes('podsetnik za uplatu'));
      expect(reminders.map((m) => m.subject)).toEqual([
        'Sretenjski bal — podsetnik za uplatu, rezervacija 27001',
        'Sretenjski bal — podsetnik za uplatu, rezervacija 27010',
      ]);
      expect(reminders[0].body).toContain('samo odgovorite na ovaj mejl');
      expect(gas.outbox.some((m) => m.to === 'info@kcsretenje.si' && m.subject.includes('provera rokova'))).toBe(true);
    });

    it('isti podsetnik se ne šalje dvaput', () => {
      addRow({ ...base, number: '27001', status: 'ČEKA NA UPLATU', instructionsAt: daysFromToday(-8), deadline: daysFromToday(-1) });
      gas.ctx.dailyCheck();
      gas.ctx.dailyCheck();
      expect(gas.outbox.filter((m) => m.to === 'gost@primer.si')).toHaveLength(1);
    });

    it('ako podsetnik ne prođe, status se ne menja i mesto se ne oslobađa', () => {
      const row = addRow({ ...base, number: '27001', status: 'ČEKA NA UPLATU', instructionsAt: daysFromToday(-8), deadline: daysFromToday(-1) });
      gas.failMail = (m) => m.to === 'gost@primer.si';
      const report = gas.ctx.dailyCheck();
      expect(report.reminded).toHaveLength(0);
      expect(report.problems.join()).toContain('podsetnik NIJE poslat');
      expect(cell(row, 'status')).toBe('ČEKA NA UPLATU');
      expect(cell(row, 'reminderAt')).toBe('');
      gas.ctx.dailyCheck();
      expect(cell(row, 'status')).toBe('ČEKA NA UPLATU');
    });

    it('period tolerancije se čita iz podešavanja', () => {
      const row = addRow({ ...base, number: '27001', status: 'PODSETNIK POSLAT', reminderAt: daysFromToday(-3) });
      setSetting('GRACE_DAYS', 5);
      gas.ctx.dailyCheck();
      expect(cell(row, 'status')).toBe('PODSETNIK POSLAT');
      setSetting('GRACE_DAYS', 2);
      gas.ctx.dailyCheck();
      expect(cell(row, 'status')).toBe('ISTEKLO');
    });

    it('podsetnik navodi poslednji dan za uplatu prema periodu tolerancije', () => {
      addRow({ ...base, number: '27001', status: 'ČEKA NA UPLATU', instructionsAt: daysFromToday(-8), deadline: daysFromToday(-1) });
      gas.ctx.dailyCheck();
      const last = daysFromToday(2);
      const text = `${String(last.getDate()).padStart(2, '0')}.${String(last.getMonth() + 1).padStart(2, '0')}.${last.getFullYear()}`;
      expect(gas.outbox.find((m) => m.to === 'gost@primer.si')!.body).toContain(`do ${text}, rezervacija ističe`);
    });
  });
});
