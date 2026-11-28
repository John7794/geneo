/**
 * GeneoAutoSync.gs
 * Google Apps Script для автоматизації роботи з таблицями бази даних Geneo (31 вкладка).
 * 
 * ФУНКЦІОНАЛ:
 * 1. Меню «🧬 Geneo» у верхній панелі Google Таблиць.
 * 2. 🔄 Автоматичне оновлення реляційних зв'язків (Families & Children):
 *    - Сканує вкладки basic, names, families, familyChildren.
 *    - Якщо особі додано батьків або подружжя, скрипт автоматично створює/знаходить сім'ю у 'families'
 *      та прив'язує дитину у 'familyChildren' без ручного заповнення зв'язків.
 * 3. 🔍 Повний аудит цілісності даних (Audit & Duplicates):
 *    - Виявляє дублікати осіб (схожі/однакові імена, прізвища, роки).
 *    - Виявляє аномалії віку батьків (вік матері < 13 або > 53, батька < 13 або > 85).
 *    - Виявляє народження після смерті матері або через > 1 рік після смерті батька.
 *    - Виявляє хронологічні помилки (смерть раніше за народження, вік > 115 років, живий у віці > 120 років).
 *    - Створює наочний звіт у вкладці '_Audit_Geneo' з кольоровим підсвічуванням.
 * 4. 🆔 Автогенерація ID:
 *    - Присвоює унікальні послідовні ідентифікатори новим рядкам (I0001, F0001 тощо).
 * 5. 📊 Автозаповнення статусів пращурів (1, 2, 3) з урахуванням редукції:
 *    - При зміні колонки `status` у вкладці `basic` автоматично заповнює всіх предків (onEdit).
 *    - У разі редукції роду (кілька гілок до спільного пращура) перемагає вищий рівень
 *      достовірності (1 > 2 > 3).
 */

var AUTO_STATUS_NOTE_PREFIX = '[auto]';

/**
 * Додавання кастомного меню при відкритті Google Таблиці
 */
function onOpen() {
  var ui = SpreadsheetApp.getUi();
  ui.createMenu('🧬 Geneo')
    .addItem('📊 Перерахувати статуси пращурів (1/2/3)', 'recalculateAncestorStatuses')
    .addItem('🧹 Очистити автоматичні статуси', 'clearAutoAncestorStatuses')
    .addSeparator()
    .addItem('🔄 Автооновлення зв\'язків (Families & Children)', 'syncGeneoFamiliesAndChildren')
    .addItem('🔍 Повний аудит дерева (Дублікати та помилки)', 'runFullTreeAudit')
    .addItem('🆔 Автогенерація відсутніх ID для нових рядків', 'generateMissingRowIds')
    .addSeparator()
    .addItem('ℹ️ Довідка та інструкція щодо структури Geneo', 'showGeneoHelp')
    .addToUi();
}

/**
 * Автоматичний тригер при редагуванні колонки `status` на вкладці `basic`
 */
function onEdit(e) {
  if (!e || !e.range) return;

  var sheet = e.range.getSheet();
  if (!sheet || String(sheet.getName() || '').trim().toLowerCase() !== 'basic') return;

  var rowStart = e.range.getRow();
  var numRows = e.range.getNumRows();
  if (rowStart + numRows - 1 < 2) return;

  var lastCol = sheet.getLastColumn();
  if (lastCol < 1) return;

  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var statusColIdx = findColumnIndex_(headers, ['status']);
  if (statusColIdx === -1) return;

  var statusColNum = statusColIdx + 1;
  var colStart = e.range.getColumn();
  var colEnd = colStart + e.range.getNumColumns() - 1;
  if (statusColNum < colStart || statusColNum > colEnd) return;

  // Якщо користувач вручну редагував клітинку статусу — знімаємо позначку [auto],
  // щоб нове значення вважалося ручним (або порожнім, якщо значення видалено).
  var firstDataRow = Math.max(2, rowStart);
  var lastDataRow = rowStart + numRows - 1;
  var editedCount = lastDataRow - firstDataRow + 1;
  if (editedCount > 0) {
    var editedStatusRange = sheet.getRange(firstDataRow, statusColNum, editedCount, 1);
    var notes = editedStatusRange.getNotes();
    var notesChanged = false;
    for (var i = 0; i < notes.length; i++) {
      if (String(notes[i][0] || '').indexOf(AUTO_STATUS_NOTE_PREFIX) === 0) {
        notes[i][0] = '';
        notesChanged = true;
      }
    }
    if (notesChanged) {
      editedStatusRange.setNotes(notes);
    }
  }

  recalculateAncestorStatuses(true, e.source);
}

/**
 * 1. АВТОМАТИЧНЕ ОНОВЛЕННЯ ЗВ'ЯЗКІВ (Families & Children)
 */
function syncGeneoFamiliesAndChildren() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var basicSheet = ss.getSheetByName('basic');
  var familiesSheet = ss.getSheetByName('families');
  var familyChildrenSheet = ss.getSheetByName('familyChildren');

  if (!basicSheet) {
    SpreadsheetApp.getUi().alert('Помилка', 'Вкладку "basic" не знайдено в поточній таблиці.', SpreadsheetApp.getUi().ButtonSet.OK);
    return;
  }

  // Створюємо вкладки families / familyChildren, якщо їх немає
  if (!familiesSheet) {
    familiesSheet = ss.insertSheet('families');
    familiesSheet.appendRow(['id', 'husband_id', 'wife_id', 'marriage_date', 'marriage_place_id', 'notes']);
    familiesSheet.getRange(1, 1, 1, 6).setFontWeight('bold').setBackground('#f1f5f9');
  }

  if (!familyChildrenSheet) {
    familyChildrenSheet = ss.insertSheet('familyChildren');
    familyChildrenSheet.appendRow(['id', 'family_id', 'child_id']);
    familyChildrenSheet.getRange(1, 1, 1, 3).setFontWeight('bold').setBackground('#f1f5f9');
  }

  var basicData = getSheetRowsAsObjects(basicSheet);
  var familiesData = getSheetRowsAsObjects(familiesSheet);
  var childrenData = getSheetRowsAsObjects(familyChildrenSheet);

  // Словник існуючих сімей: "husband_id|wife_id" -> famObj
  var familyMap = {};
  var maxFamNum = 0;
  familiesData.forEach(function(fam) {
    var h = String(fam.husband_id || '').trim();
    var w = String(fam.wife_id || '').trim();
    var famId = String(fam.id || '').trim();
    var key = h + '|' + w;
    familyMap[key] = fam;

    var numMatch = famId.match(/\d+/);
    if (numMatch) {
      var num = parseInt(numMatch[0], 10);
      if (num > maxFamNum) maxFamNum = num;
    }
  });

  // Набір існуючих зв'язків: "family_id|child_id"
  var existingLinks = {};
  var maxChildLinkId = 0;
  childrenData.forEach(function(row) {
    var fId = String(row.family_id || '').trim();
    var cId = String(row.child_id || '').trim();
    existingLinks[fId + '|' + cId] = true;

    var idNum = parseInt(String(row.id || '').replace(/\D/g, ''), 10);
    if (!isNaN(idNum) && idNum > maxChildLinkId) maxChildLinkId = idNum;
  });

  var newFamilies = [];
  var newChildren = [];

  basicData.forEach(function(person) {
    var pId = String(person.id || '').trim();
    if (!pId) return;

    var fId = String(person.father_id || person.fatherId || '').trim();
    var mId = String(person.mother_id || person.motherId || '').trim();

    if (fId || mId) {
      var famKey = fId + '|' + mId;
      var currentFam = familyMap[famKey];

      if (!currentFam) {
        maxFamNum++;
        var newFamId = 'FAM_' + padZero(maxFamNum, 4);
        currentFam = {
          id: newFamId,
          husband_id: fId,
          wife_id: mId,
          marriage_date: '',
          marriage_place_id: '',
          notes: 'Автоматично згенеровано GeneoAutoSync'
        };
        familyMap[famKey] = currentFam;
        newFamilies.push([newFamId, fId, mId, '', '', 'Автоматично згенеровано GeneoAutoSync']);
      }

      var linkKey = currentFam.id + '|' + pId;
      if (!existingLinks[linkKey]) {
        maxChildLinkId++;
        newChildren.push(['FC_' + padZero(maxChildLinkId, 4), currentFam.id, pId]);
        existingLinks[linkKey] = true;
      }
    }
  });

  // Запис нових родин
  if (newFamilies.length > 0) {
    var famStartRow = familiesSheet.getLastRow() + 1;
    familiesSheet.getRange(famStartRow, 1, newFamilies.length, 6).setValues(newFamilies);
  }

  // Запис нових дітей
  if (newChildren.length > 0) {
    var childStartRow = familyChildrenSheet.getLastRow() + 1;
    familyChildrenSheet.getRange(childStartRow, 1, newChildren.length, 3).setValues(newChildren);
  }

  SpreadsheetApp.getActiveSpreadsheet().toast(
    'Оновлено: ' + newFamilies.length + ' нових родин, ' + newChildren.length + ' нових зв\'язків дітей.',
    'Синхронізація Geneo завершена',
    6
  );
}

/**
 * 2. ПОВНИЙ АУДИТ ДЕРЕВА (Дублікати, вік батьків, тривалість життя)
 */
function runFullTreeAudit() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var basicSheet = ss.getSheetByName('basic');
  var namesSheet = ss.getSheetByName('names');

  if (!basicSheet) {
    SpreadsheetApp.getUi().alert('Вкладку "basic" не знайдено.');
    return;
  }

  var basicRows = getSheetRowsAsObjects(basicSheet);
  var namesRows = namesSheet ? getSheetRowsAsObjects(namesSheet) : [];

  var nameMap = {};
  namesRows.forEach(function(n) {
    var pId = String(n.person_id || n.id || '').trim();
    if (pId) {
      nameMap[pId] = {
        firstName: n.first_name || n.name || '',
        lastName: n.last_name || n.surname || '',
        patronymic: n.patronymic || ''
      };
    }
  });

  // Об'єднуємо дані
  var people = basicRows.map(function(b) {
    var id = String(b.id || '').trim();
    var n = nameMap[id] || {};
    var fn = (b.name || n.firstName || '').trim();
    var ln = (b.surname || n.lastName || '').trim();
    var pat = (b.patronymic || n.patronymic || '').trim();
    var fullName = [ln, fn, pat].filter(Boolean).join(' ') || ('Особа ' + id);

    var bYear = extractYear(b.birth_date || b.birth_year || b.dates_birth || b.fam_year);
    var dYear = extractYear(b.death_date || b.death_year || b.dates_death);

    return {
      id: id,
      fullName: fullName,
      firstName: fn,
      lastName: ln,
      patronymic: pat,
      birthYear: bYear,
      deathYear: dYear,
      fatherId: String(b.father_id || b.fatherId || '').trim(),
      motherId: String(b.mother_id || b.motherId || '').trim(),
      gender: String(b.gender || '').toLowerCase(),
      isAlive: !dYear && (b.is_alive === 'true' || b.is_alive === true || b.status !== 'dead')
    };
  });

  var peopleById = {};
  people.forEach(function(p) { peopleById[p.id] = p; });

  var issues = [];

  // 1. Пошук дублікатів
  for (var i = 0; i < people.length; i++) {
    for (var j = i + 1; j < people.length; j++) {
      var p1 = people[i];
      var p2 = people[j];
      var dupCheck = checkPotentialDuplicate(p1, p2);
      if (dupCheck.isMatch) {
        issues.push({
          type: 'Дублікат',
          severity: 'Попередження',
          personId: p1.id,
          personName: p1.fullName,
          details: 'Можливий дублікат з ' + p2.fullName + ' (ID: ' + p2.id + '). ' + dupCheck.reason,
          recommendation: 'Перевірте та об\'єднайте спільні записи'
        });
      }
    }
  }

  // 2. Хронологія та вік батьків
  var currentYear = new Date().getFullYear();

  people.forEach(function(p) {
    // 2.1 Смерть раніше народження
    if (p.birthYear && p.deathYear && p.deathYear < p.birthYear) {
      issues.push({
        type: 'Хронологія',
        severity: 'Помилка',
        personId: p.id,
        personName: p.fullName,
        details: 'Рік смерті (' + p.deathYear + ') раніше за рік народження (' + p.birthYear + ').',
        recommendation: 'Виправте дати народження або смерті'
      });
    }

    // 2.2 Надто довге життя
    if (p.birthYear && p.deathYear && (p.deathYear - p.birthYear > 115)) {
      issues.push({
        type: 'Довголіття',
        severity: 'Попередження',
        personId: p.id,
        personName: p.fullName,
        details: 'Вік життя становить ' + (p.deathYear - p.birthYear) + ' років (' + p.birthYear + '–' + p.deathYear + ').',
        recommendation: 'Перевірте метричні книги та джерела'
      });
    }

    // 2.3 Живий у віці > 120 років
    if (p.birthYear && !p.deathYear && (currentYear - p.birthYear > 120)) {
      issues.push({
        type: 'Статус життя',
        severity: 'Попередження',
        personId: p.id,
        personName: p.fullName,
        details: 'Особі ' + (currentYear - p.birthYear) + ' років, проте не вказано дату смерті.',
        recommendation: 'Вкажіть рік смерті або статус'
      });
    }

    // 2.4 Вік батька
    if (p.fatherId && peopleById[p.fatherId]) {
      var dad = peopleById[p.fatherId];
      if (p.birthYear && dad.birthYear) {
        var dadAge = p.birthYear - dad.birthYear;
        if (dadAge < 13) {
          issues.push({
            type: 'Вік батька',
            severity: 'Помилка',
            personId: p.id,
            personName: p.fullName,
            details: 'Батько ' + dad.fullName + ' мав вік ' + dadAge + ' років на момент народження дитини.',
            recommendation: 'Перевірте дату народження дитини або батька'
          });
        } else if (dadAge > 85) {
          issues.push({
            type: 'Вік батька',
            severity: 'Попередження',
            personId: p.id,
            personName: p.fullName,
            details: 'Поважний вік батька: ' + dadAge + ' років на момент народження дитини.',
            recommendation: 'Перевірте першоджерела'
          });
        }
      }

      if (p.birthYear && dad.deathYear && (p.birthYear - dad.deathYear > 1)) {
        issues.push({
          type: 'Хронологія батьків',
          severity: 'Помилка',
          personId: p.id,
          personName: p.fullName,
          details: 'Дитина народилася у ' + p.birthYear + ' р., тоді як батько помер у ' + dad.deathYear + ' р.',
          recommendation: 'Перевірте роки або спорідненість'
        });
      }
    }

    // 2.5 Вік матері
    if (p.motherId && peopleById[p.motherId]) {
      var mom = peopleById[p.motherId];
      if (p.birthYear && mom.birthYear) {
        var momAge = p.birthYear - mom.birthYear;
        if (momAge < 13) {
          issues.push({
            type: 'Вік матері',
            severity: 'Помилка',
            personId: p.id,
            personName: p.fullName,
            details: 'Мати ' + mom.fullName + ' народила дитину у віці ' + momAge + ' років.',
            recommendation: 'Перевірте рік народження матері чи дитини'
          });
        } else if (momAge > 53) {
          issues.push({
            type: 'Вік матері',
            severity: 'Попередження',
            personId: p.id,
            personName: p.fullName,
            details: 'Незвично поважний вік матері: ' + momAge + ' років при народженні дитини.',
            recommendation: 'Перевірте записи метричної книги'
          });
        }
      }

      if (p.birthYear && mom.deathYear && p.birthYear > mom.deathYear) {
        issues.push({
          type: 'Хронологія батьків',
          severity: 'Помилка',
          personId: p.id,
          personName: p.fullName,
          details: 'Дитина народилася у ' + p.birthYear + ' р., після смерті матері (' + mom.deathYear + ' р.).',
          recommendation: 'Критична помилка хронології'
        });
      }
    }
  });

  // Запис звіту у вкладку _Audit_Geneo
  var auditSheetName = '_Audit_Geneo';
  var auditSheet = ss.getSheetByName(auditSheetName);
  if (auditSheet) {
    auditSheet.clear();
  } else {
    auditSheet = ss.insertSheet(auditSheetName);
  }

  var headers = ['Рівень', 'Категорія', 'ID особи', 'ПІБ особи', 'Опис зауваження', 'Рекомендація'];
  auditSheet.appendRow(headers);
  auditSheet.getRange(1, 1, 1, 6).setFontWeight('bold').setBackground('#1e293b').setFontColor('#ffffff');

  if (issues.length === 0) {
    auditSheet.appendRow(['Чудово', 'Успіх', '-', '-', 'Жодних дублікатів чи аномалій не виявлено! Дерево цілісне.', 'Все гаразд']);
    auditSheet.getRange(2, 1, 1, 6).setBackground('#dcfce7').setFontColor('#166534');
  } else {
    var outputRows = issues.map(function(iss) {
      return [iss.severity, iss.type, iss.personId, iss.personName, iss.details, iss.recommendation];
    });

    auditSheet.getRange(2, 1, outputRows.length, 6).setValues(outputRows);

    // Кольорове підсвічування
    for (var r = 0; r < issues.length; r++) {
      var rowNum = r + 2;
      var sev = issues[r].severity;
      var cell = auditSheet.getRange(rowNum, 1);
      if (sev === 'Помилка') {
        cell.setBackground('#fee2e2').setFontColor('#991b1b').setFontWeight('bold');
      } else {
        cell.setBackground('#fef3c7').setFontColor('#92400e').setFontWeight('bold');
      }
    }
  }

  auditSheet.autoResizeColumns(1, 6);
  ss.setActiveSheet(auditSheet);

  SpreadsheetApp.getUi().alert(
    'Аудит Geneo завершено',
    'Виявлено ' + issues.length + ' зауважень. Результати оформлено у вкладці "' + auditSheetName + '".',
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

/**
 * 3. АВТОГЕНЕРАЦІЯ ВІДСУТНІХ ID
 */
function generateMissingRowIds() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheetsToProcess = [
    { name: 'basic', prefix: 'I' },
    { name: 'names', prefix: 'N' },
    { name: 'families', prefix: 'FAM_' },
    { name: 'familyChildren', prefix: 'FC_' },
    { name: 'birth', prefix: 'B' },
    { name: 'death', prefix: 'D' },
    { name: 'events', prefix: 'EV_' },
    { name: 'places', prefix: 'PL_' }
  ];

  var totalGenerated = 0;

  sheetsToProcess.forEach(function(item) {
    var sheet = ss.getSheetByName(item.name);
    if (!sheet) return;

    var data = sheet.getDataRange().getValues();
    if (data.length <= 1) return;

    var maxId = 0;
    for (var r = 1; r < data.length; r++) {
      var val = String(data[r][0] || '').trim();
      var num = parseInt(val.replace(/\D/g, ''), 10);
      if (!isNaN(num) && num > maxId) maxId = num;
    }

    var updated = false;
    for (var r = 1; r < data.length; r++) {
      var val = String(data[r][0] || '').trim();
      // Перевіряємо чи рядок не повністю порожній
      var hasData = data[r].some(function(cell, idx) { return idx > 0 && String(cell).trim() !== ''; });

      if (!val && hasData) {
        maxId++;
        data[r][0] = item.prefix + padZero(maxId, 4);
        sheet.getRange(r + 1, 1).setValue(data[r][0]);
        totalGenerated++;
        updated = true;
      }
    }
  });

  SpreadsheetApp.getActiveSpreadsheet().toast(
    'Згенеровано ' + totalGenerated + ' нових ID у таблицях.',
    'Автогенерація ID',
    5
  );
}

/**
 * 4. ДОВІДКА ТА ІНСТРУКЦІЯ
 */
function showGeneoHelp() {
  var html = HtmlService.createHtmlOutput(
    '<div style="font-family: sans-serif; line-height: 1.5; color: #1e293b; padding: 10px;">' +
    '<h3 style="color: #2563eb; margin-top:0;">🧬 Робота з таблицями Geneo (31 вкладка)</h3>' +
    '<p>У Geneo вся реляційна структура оптимізована для швидкої роботи та синхронізації:</p>' +
    '<ul>' +
    '<li><strong>Внесення нових осіб:</strong> додавайте родича у вкладку <code>basic</code> (та <code>names</code>). Зазначте <code>father_id</code> та <code>mother_id</code>.</li>' +
    '<li><strong>Оновлення зв\'язків:</strong> натисніть <em>Geneo ➔ 🔄 Автооновлення зв\'язків</em> — скрипт сам створить сім\'ю в <code>families</code> та зв\'яже дитину в <code>familyChildren</code>.</li>' +
    '<li><strong>Автостатуси пращурів:</strong> при заповненні колонки <code>status</code> (1, 2 або 3) на вкладці <code>basic</code> всі предки успадковують статус автоматично, а при редукції перемагає вищий рівень (1 &gt; 2 &gt; 3).</li>' +
    '<li><strong>Перевірка помилок:</strong> меню <em>Geneo ➔ 🔍 Повний аудит дерева</em> знайде всі дублікати, невідповідності віку батьків та хронологічні помилки.</li>' +
    '</ul>' +
    '<p style="font-size: 12px; color: #64748b;">Geneo System &bull; Bring Your Own Storage &bull; 2026</p>' +
    '</div>'
  ).setWidth(480).setHeight(360);

  SpreadsheetApp.getUi().showModalDialog(html, 'Інструкція Geneo Auto-Sync');
}

// ---------------- ДОПОМІЖНІ ФУНКЦІЇ ----------------

function getSheetRowsAsObjects(sheet) {
  var data = sheet.getDataRange().getValues();
  if (data.length <= 1) return [];

  var headers = data[0].map(function(h) { return String(h).trim(); });
  var rows = [];

  for (var r = 1; r < data.length; r++) {
    var rowObj = {};
    var hasContent = false;
    for (var c = 0; c < headers.length; c++) {
      var val = data[r][c];
      rowObj[headers[c]] = val;
      if (val !== null && val !== undefined && String(val).trim() !== '') hasContent = true;
    }
    if (hasContent) rows.push(rowObj);
  }
  return rows;
}

function extractYear(val) {
  if (!val) return null;
  var match = String(val).match(/\b(1[5-9]\d{2}|20\d{2})\b/);
  return match ? parseInt(match[0], 10) : null;
}

function padZero(num, size) {
  var s = String(num);
  while (s.length < size) s = '0' + s;
  return s;
}

function normalizeStr(s) {
  return String(s || '').toLowerCase()
    .replace(/['’ʼ`"]/g, '')
    .replace(/і/g, 'и')
    .replace(/є/g, 'е')
    .trim();
}

function checkPotentialDuplicate(p1, p2) {
  var s1 = normalizeStr(p1.lastName);
  var s2 = normalizeStr(p2.lastName);
  var n1 = normalizeStr(p1.firstName);
  var n2 = normalizeStr(p2.firstName);

  if (s1 && s2 && s1 === s2 && n1 && n2 && n1 === n2) {
    if (p1.birthYear && p2.birthYear) {
      if (Math.abs(p1.birthYear - p2.birthYear) <= 2) {
        return { isMatch: true, reason: 'Однаковий ПІБ та близький рік народження (' + p1.birthYear + ' та ' + p2.birthYear + ').' };
      }
    } else {
      return { isMatch: true, reason: 'Однаковий ПІБ (рік народження у одного або обох не зазначено).' };
    }
  }

  return { isMatch: false };
}

// ---------------- КАСКАДНЕ ЗАПОВНЕННЯ СТАТУСІВ ПРАЩУРІВ ----------------

/**
 * Повністю перераховує колонку `status` у вкладці `basic` для всіх пращурів:
 * - Уздовж однієї гілки статус не може бути вищим за найслабшу ланку (max(нащадок, ручний_статус)).
 * - При редукції (коли кілька гілок сходяться до одного пращура) перемагає найвища достовірність:
 *   1 (підтверджено) > 2 (опосередковано) > 3 (гіпотетично).
 */
function recalculateAncestorStatuses(isSilent, spreadsheet) {
  var ss = spreadsheet || SpreadsheetApp.getActiveSpreadsheet();
  var basicSheet = ss.getSheetByName('basic');
  if (!basicSheet) {
    if (!isSilent) {
      SpreadsheetApp.getUi().alert('Вкладку "basic" не знайдено.');
    }
    return;
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(8000)) return;

  try {
    var lastRow = basicSheet.getLastRow();
    var lastCol = basicSheet.getLastColumn();
    if (lastRow < 2 || lastCol < 1) return;

    var basicValues = basicSheet.getRange(1, 1, lastRow, lastCol).getValues();
    var headers = basicValues[0];
    var idCol = findColumnIndex_(headers, ['person_id', 'id']);
    var statusCol = findColumnIndex_(headers, ['status']);
    if (idCol === -1 || statusCol === -1) {
      if (!isSilent) {
        SpreadsheetApp.getUi().alert('На вкладці "basic" не знайдено колонки "person_id" або "status".');
      }
      return;
    }

    var fatherCol = findColumnIndex_(headers, ['father_id', 'fatherId']);
    var motherCol = findColumnIndex_(headers, ['mother_id', 'motherId']);
    var numRows = lastRow - 1;
    var statusRange = basicSheet.getRange(2, statusCol + 1, numRows, 1);
    var statusNotes = statusRange.getNotes();

    var basicIds = [];
    var basicIdsMap = {};
    var manualStatus = {};
    var rowDirectParents = {};

    for (var r = 1; r < basicValues.length; r++) {
      var id = String(basicValues[r][idCol] || '').trim();
      if (!id) continue;

      if (!basicIdsMap[id]) {
        basicIdsMap[id] = true;
        basicIds.push(id);
      }

      var rawSt = normalizeStatusNum_(basicValues[r][statusCol]);
      var note = String(statusNotes[r - 1][0] || '');
      var isAuto = note.indexOf(AUTO_STATUS_NOTE_PREFIX) === 0;

      if (rawSt !== null && !isAuto) {
        // Якщо той самий ID раптом дублюється в рядках — лишаємо сильніший ручний статус
        if (manualStatus[id] === undefined || rawSt < manualStatus[id]) {
          manualStatus[id] = rawSt;
        }
      }

      if (fatherCol !== -1 || motherCol !== -1) {
        var fVal = fatherCol !== -1 ? String(basicValues[r][fatherCol] || '').trim() : '';
        var mVal = motherCol !== -1 ? String(basicValues[r][motherCol] || '').trim() : '';
        if (fVal || mVal) {
          rowDirectParents[id] = [];
          if (fVal) rowDirectParents[id].push(fVal);
          if (mVal) rowDirectParents[id].push(mVal);
        }
      }
    }

    var graph = buildBioParentGraph_(ss, basicIds, basicIdsMap, rowDirectParents);
    var calc = computeAncestorStatuses_(basicIds, manualStatus, graph.parentsOf, graph.childrenOf);

    var outValues = [];
    var outNotes = [];
    var updatedCount = 0;
    var reductionCount = 0;
    var anyChanged = false;

    for (var r2 = 1; r2 < basicValues.length; r2++) {
      var pid = String(basicValues[r2][idCol] || '').trim();
      var curVal = basicValues[r2][statusCol];
      var curNorm = normalizeStatusNum_(curVal);
      var curNote = String(statusNotes[r2 - 1][0] || '');
      var wasAuto = curNote.indexOf(AUTO_STATUS_NOTE_PREFIX) === 0;

      if (!pid) {
        outValues.push([curVal]);
        outNotes.push([curNote]);
        continue;
      }

      var newSt = calc.computed[pid] !== undefined ? calc.computed[pid] : null;
      var isManualCell = manualStatus[pid] !== undefined && !wasAuto;

      if (isManualCell && newSt === manualStatus[pid]) {
        outValues.push([curVal]);
        outNotes.push([curNote]);
        continue;
      }

      if (newSt === null) {
        if (wasAuto) {
          outValues.push(['']);
          outNotes.push(['']);
          if (curVal !== '' || curNote !== '') anyChanged = true;
        } else {
          outValues.push([curVal]);
          outNotes.push([curNote]);
        }
        continue;
      }

      var newNote = buildAutoStatusNote_(pid, newSt, calc);
      if (calc.weakSource[pid] && calc.bestSource[pid] && calc.weakSource[pid].st > newSt) {
        reductionCount++;
      }

      outValues.push([newSt]);
      outNotes.push([newNote]);

      if (curNorm !== newSt) updatedCount++;
      if (curVal !== newSt || curNote !== newNote) anyChanged = true;
    }

    if (anyChanged) {
      statusRange.setValues(outValues);
      statusRange.setNotes(outNotes);
    }

    if (!isSilent) {
      ss.toast(
        'Оновлено записів: ' + updatedCount + (reductionCount > 0 ? ' (редукцій на вищий рівень: ' + reductionCount + ')' : '') + '.',
        'Статуси пращурів',
        5
      );
    }
  } finally {
    lock.releaseLock();
  }
}

/**
 * Очищує лише автоматично заповнені клітинки колонки `status` (з позначкою [auto]),
 * залишаючи всі ручні позначки користувача недоторканими.
 */
function clearAutoAncestorStatuses() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var basicSheet = ss.getSheetByName('basic');
  if (!basicSheet) return;

  var lastRow = basicSheet.getLastRow();
  var lastCol = basicSheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return;

  var headers = basicSheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var statusCol = findColumnIndex_(headers, ['status']);
  if (statusCol === -1) return;

  var numRows = lastRow - 1;
  var statusRange = basicSheet.getRange(2, statusCol + 1, numRows, 1);
  var values = statusRange.getValues();
  var notes = statusRange.getNotes();
  var cleared = 0;

  for (var i = 0; i < numRows; i++) {
    var note = String(notes[i][0] || '');
    if (note.indexOf(AUTO_STATUS_NOTE_PREFIX) === 0) {
      values[i][0] = '';
      notes[i][0] = '';
      cleared++;
    }
  }

  if (cleared > 0) {
    statusRange.setValues(values);
    statusRange.setNotes(notes);
  }

  ss.toast('Очищено автоматичних статусів: ' + cleared + '.', 'Geneo', 4);
}

function findColumnIndex_(headers, candidates) {
  for (var c = 0; c < candidates.length; c++) {
    var target = String(candidates[c]).toLowerCase();
    for (var i = 0; i < headers.length; i++) {
      if (String(headers[i] || '').trim().toLowerCase() === target) {
        return i;
      }
    }
  }
  return -1;
}

function normalizeStatusNum_(val) {
  if (val === 1 || val === 2 || val === 3) return val;
  var s = String(val === null || val === undefined ? '' : val).trim();
  if (s === '1') return 1;
  if (s === '2') return 2;
  if (s === '3') return 3;
  return null;
}

function doubleDecimalStr_(numStr) {
  if (!/^\d+$/.test(numStr)) return null;
  var carry = 0;
  var out = '';
  for (var i = numStr.length - 1; i >= 0; i--) {
    var d = (numStr.charCodeAt(i) - 48) * 2 + carry;
    out = String(d % 10) + out;
    carry = Math.floor(d / 10);
  }
  if (carry > 0) out = String(carry) + out;
  return out;
}

function addOneDecimalStr_(numStr) {
  if (!/^\d+$/.test(numStr)) return null;
  var carry = 1;
  var out = '';
  for (var i = numStr.length - 1; i >= 0; i--) {
    var d = (numStr.charCodeAt(i) - 48) + carry;
    out = String(d % 10) + out;
    carry = Math.floor(d / 10);
  }
  if (carry > 0) out = String(carry) + out;
  return out;
}

function buildBioParentGraph_(ss, basicIds, basicIdsMap, rowDirectParents) {
  var parentsOf = {};
  var childrenOf = {};
  var parentsSeen = {};

  function addLink(childId, parentId) {
    if (!childId || !parentId || childId === parentId) return;
    if (!basicIdsMap[childId] || !basicIdsMap[parentId]) return;
    var key = childId + '|' + parentId;
    if (parentsSeen[key]) return;
    parentsSeen[key] = true;

    if (!parentsOf[childId]) parentsOf[childId] = [];
    parentsOf[childId].push(parentId);

    if (!childrenOf[parentId]) childrenOf[parentId] = [];
    childrenOf[parentId].push(childId);
  }

  // 1. Основне реляційне джерело: families + familyChildren (pedigree_type = birth або порожній)
  var familiesSheet = ss.getSheetByName('families');
  var fcSheet = ss.getSheetByName('familyChildren');
  if (familiesSheet && fcSheet) {
    var famValues = familiesSheet.getDataRange().getValues();
    var fcValues = fcSheet.getDataRange().getValues();

    if (famValues.length > 1 && fcValues.length > 1) {
      var fHeaders = famValues[0];
      var fIdCol = findColumnIndex_(fHeaders, ['family_id', 'id']);
      var hIdCol = findColumnIndex_(fHeaders, ['husband_id', 'husbandId']);
      var wIdCol = findColumnIndex_(fHeaders, ['wife_id', 'wifeId']);

      var famMap = {};
      if (fIdCol !== -1) {
        for (var i = 1; i < famValues.length; i++) {
          var fid = String(famValues[i][fIdCol] || '').trim();
          if (!fid) continue;
          famMap[fid] = {
            h: hIdCol !== -1 ? String(famValues[i][hIdCol] || '').trim() : '',
            w: wIdCol !== -1 ? String(famValues[i][wIdCol] || '').trim() : ''
          };
        }
      }

      var fcHeaders = fcValues[0];
      var fcFamCol = findColumnIndex_(fcHeaders, ['family_id', 'familyId']);
      var fcChildCol = findColumnIndex_(fcHeaders, ['child_id', 'childId']);
      var fcTypeCol = findColumnIndex_(fcHeaders, ['pedigree_type', 'pedigreeType']);

      if (fcFamCol !== -1 && fcChildCol !== -1) {
        for (var j = 1; j < fcValues.length; j++) {
          var pType = fcTypeCol !== -1 ? String(fcValues[j][fcTypeCol] || '').trim().toLowerCase() : '';
          if (pType && pType !== 'birth' && pType !== 'bio') continue;

          var cId = String(fcValues[j][fcChildCol] || '').trim();
          var fRef = String(fcValues[j][fcFamCol] || '').trim();
          var fam = famMap[fRef];
          if (!cId || !fam) continue;

          if (fam.h) addLink(cId, fam.h);
          if (fam.w) addLink(cId, fam.w);
        }
      }
    }
  }

  // 2. Резервне джерело: familyRoles (parents_bio) для рядків без зв'язків у familyChildren
  var rolesSheet = ss.getSheetByName('familyRoles');
  if (rolesSheet) {
    var rValues = rolesSheet.getDataRange().getValues();
    if (rValues.length > 1) {
      var rHeaders = rValues[0];
      var rPidCol = findColumnIndex_(rHeaders, ['person_id', 'id']);
      var rBioCol = findColumnIndex_(rHeaders, ['parents_bio', 'parentsBio']);
      if (rPidCol !== -1 && rBioCol !== -1) {
        for (var k = 1; k < rValues.length; k++) {
          var rCid = String(rValues[k][rPidCol] || '').trim();
          if (!rCid || (parentsOf[rCid] && parentsOf[rCid].length > 0)) continue;
          var bioRaw = String(rValues[k][rBioCol] || '').trim();
          if (!bioRaw) continue;
          var parts = bioRaw.split(/[;,\s]+/);
          for (var p = 0; p < parts.length; p++) {
            var parId = String(parts[p] || '').trim();
            if (parId) addLink(rCid, parId);
          }
        }
      }
    }
  }

  // 3. Колонки father_id / mother_id у `basic` (якщо є) та Sosa 2*N / 2*N+1 для незв'язаних індексів
  for (var idx = 0; idx < basicIds.length; idx++) {
    var bId = basicIds[idx];
    if (parentsOf[bId] && parentsOf[bId].length > 0) continue;

    if (rowDirectParents[bId]) {
      for (var d = 0; d < rowDirectParents[bId].length; d++) {
        addLink(bId, rowDirectParents[bId][d]);
      }
      continue;
    }

    if (/^\d+$/.test(bId) && bId !== '0') {
      var sosaFather = doubleDecimalStr_(bId);
      var sosaMother = sosaFather ? addOneDecimalStr_(sosaFather) : null;
      if (sosaFather && basicIdsMap[sosaFather]) addLink(bId, sosaFather);
      if (sosaMother && basicIdsMap[sosaMother]) addLink(bId, sosaMother);
    }
  }

  return { parentsOf: parentsOf, childrenOf: childrenOf };
}

function computeAncestorStatuses_(basicIds, manualStatus, parentsOf, childrenOf) {
  var inDeg = {};
  var queue = [];
  var i;

  for (i = 0; i < basicIds.length; i++) {
    var id = basicIds[i];
    var deg = childrenOf[id] ? childrenOf[id].length : 0;
    inDeg[id] = deg;
    if (deg === 0) queue.push(id);
  }

  var computed = {};
  var fromChildrenBest = {};
  var bestSource = {};
  var weakSource = {};
  var processedMap = {};

  function resolveNode(u) {
    var childSt = fromChildrenBest[u] !== undefined ? fromChildrenBest[u] : null;
    var manSt = manualStatus[u] !== undefined ? manualStatus[u] : null;
    var uSt = null;

    if (childSt !== null && manSt !== null) {
      uSt = Math.max(childSt, manSt);
    } else if (childSt !== null) {
      uSt = childSt;
    } else if (manSt !== null) {
      uSt = manSt;
    }

    if (uSt !== null) {
      computed[u] = uSt;
    }
    return uSt;
  }

  function pushToParent(u, uSt, par) {
    if (uSt === null) return;
    // Джерелом гілки вважаємо першопричину (ручний статус u або успадковане джерело дитини u)
    var srcId = manualStatus[u] !== undefined && (fromChildrenBest[u] === undefined || manualStatus[u] >= fromChildrenBest[u])
      ? u
      : (bestSource[u] ? bestSource[u].sourceId : u);

    var prevBest = fromChildrenBest[par];
    if (prevBest === undefined || uSt < prevBest) {
      if (prevBest !== undefined && prevBest > uSt) {
        weakSource[par] = bestSource[par] || { st: prevBest, sourceId: srcId };
      }
      fromChildrenBest[par] = uSt;
      bestSource[par] = { st: uSt, sourceId: srcId };
    } else if (uSt > prevBest) {
      if (!weakSource[par] || uSt > weakSource[par].st) {
        weakSource[par] = { st: uSt, sourceId: srcId };
      }
    }
  }

  var head = 0;
  while (head < queue.length) {
    var u = queue[head++];
    processedMap[u] = true;
    var uSt = resolveNode(u);
    var pars = parentsOf[u] || [];

    for (var j = 0; j < pars.length; j++) {
      var par = pars[j];
      pushToParent(u, uSt, par);
      inDeg[par] = (inDeg[par] || 0) - 1;
      if (inDeg[par] === 0) {
        queue.push(par);
      }
    }
  }

  // Захисний прохід на випадок циклів у даних
  if (queue.length < basicIds.length) {
    for (var pass = 0; pass < 3; pass++) {
      for (i = 0; i < basicIds.length; i++) {
        var cid = basicIds[i];
        if (processedMap[cid]) continue;
        var cSt = resolveNode(cid);
        var cpars = parentsOf[cid] || [];
        for (var pIdx = 0; pIdx < cpars.length; pIdx++) {
          pushToParent(cid, cSt, cpars[pIdx]);
        }
      }
    }
  }

  return {
    computed: computed,
    bestSource: bestSource,
    weakSource: weakSource
  };
}

function buildAutoStatusNote_(pid, newSt, calc) {
  var best = calc.bestSource[pid];
  var weak = calc.weakSource[pid];

  if (best && weak && weak.st > newSt) {
    return AUTO_STATUS_NOTE_PREFIX + ' Редукція гілок: рівень ' + newSt + ' (від #' + best.sourceId + '), слабша гілка ' + weak.st + ' (від #' + weak.sourceId + ')';
  }
  if (best) {
    return AUTO_STATUS_NOTE_PREFIX + ' Успадковано від #' + best.sourceId + ' (статус ' + newSt + ')';
  }
  return AUTO_STATUS_NOTE_PREFIX + ' Статус ' + newSt;
}
