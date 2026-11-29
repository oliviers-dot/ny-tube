/* Textes de l'interface, en français et en anglais. T('clé', a, b) remplace {0}, {1}… */
'use strict';
const I18N = {
  fr: {
    subway: 'subway', railCount: 'LIRR / MNR', movingCount: 'en marche',
    tabLines: 'Lignes', tabTrip: 'Trajet',
    emptyHint: 'Tout est éteint. Allume les lignes qui t\'intéressent : leurs rames passent en direct.',
    all: 'Tout', none: 'Aucun', railHint: 'clic : une branche',
    viewPlan: 'Plan', view3d: '3D', viewUnder: 'Sous-sol', viewCab: 'Cabine',
    foot: 'Métro : positions estimées depuis les prévisions d\'arrivée MTA. LIRR et MNR : GPS. Données MTA en direct.',
    from: 'Départ', to: 'Arrivée', fromPh: 'Station, adresse, lieu, quartier…', toPh: 'Station, adresse, lieu, quartier…',
    meBtn: 'Je suis ici', swap: 'Inverser départ et arrivée', back: '‹ Retour', close: 'Fermer',
    hint: 'Glisser : tourner et incliner · Maj + glisser : se déplacer',
    otherTrain: 'Autre rame', leaveCab: 'Quitter la cabine', collapse: 'Replier / déplier',
    tripIntro: 'Choisis un départ et une arrivée : station de métro, gare LIRR ou Metro-North, mais aussi adresse, monument, magasin ou quartier. La marche est comptée au début et à la fin ; les prochains trains s\'affichent avec un compte à rebours, à partir des prévisions MTA en direct.',
    atPlatform: 'à quai', leaveIn: 'Pars dans {0} min', leaveNow: 'Pars maintenant', run: 'Cours !', tooLate: 'Trop juste',
    sameStation: 'Départ et arrivée sont la même station.', loadingPred: 'Chargement des prévisions MTA…',
    noTrip: 'Aucun itinéraire trouvé entre ces deux stations, même sur le réseau théorique.',
    nextCatch: 'Prochain train que tu peux attraper', arrival: 'arrivée', dep: 'Départ', minTrip: '{0} min de trajet',
    walkTo: 'Marche jusqu\'à la station :', departures: 'Départs suivants', oneTransfer: '1 corresp.', direct: 'direct',
    towards: 'direction', stops: '{0} arrêts intermédiaires', noStop: 'sans arrêt',
    changeSame: 'Correspondance sur place · {0} min avant le train suivant',
    changeWalk: 'Correspondance à pied vers {0} ({1} min) · {2} min avant le train suivant',
    replay: 'Revoir le trajet', seeTrain: 'Suivre la rame',
    geoNo: 'Ton navigateur ne donne pas ta position.', geoFar: 'Tu sembles loin du réseau de New York.',
    geoDenied: 'Accès à la position refusé : autorise-le dans le navigateur.', geoErr: 'Position introuvable pour l\'instant.',
    geoFound: 'Station la plus proche : {0}, à {1} m (environ {2} min à pied).',
    noCabTrain: 'Aucune rame en marche près du centre de la carte', lightFirst: 'Allume d\'abord une ligne de métro',
    trainNo: 'rame', moving: 'en marche', nextStops: 'Prochains arrêts', noPred: 'Pas de prévision',
    cabView: 'Vue cabine', line: 'Ligne', onTime: 'à l\'heure', late: 'retard {0} min', early: 'avance {0} min',
    nextStop: 'Prochain arrêt', gpsPos: 'Position GPS', nextDepartures: 'Prochains passages',
    noDeparture: 'Aucun passage annoncé', lightStation: 'Allume une ligne de cette station pour voir ses passages',
    fromHere: 'Partir d\'ici', goThere: 'Y aller', stationsWord: 'stations', onLine: 'en ligne',
    livePaused: 'Direct en pause : allume une ligne', feedDown: 'Flux MTA injoignable ({0})', connecting: 'Connexion au direct MTA…',
    feedErr: '{0} flux en erreur ({1})', liveMta: 'Direct MTA', dataAge: 'données d\'il y a {0} s · {1} flux',
    alert: 'Alerte', alerts: '{0} alerte(s)', toggle: 'allumer / éteindre',
    allOn: 'tout allumer', allOff: 'tout éteindre', off: 'éteindre', lang: 'EN',
    changeIn: 'Correspondance dans la station ({0} min à pied) · {1} min avant le train suivant',
    transfers: '{0} corresp.', take: 'Prends', getOffAt: 'Descends à {0}', arriveAt: 'Arrivée à {0}', estimated: 'horaire estimé',
    walkToSt: 'Marche jusqu\'à {0} · {1} min', onFoot: 'À pied : environ {0} min.',
    nearest: 'Stations les plus proches de toi', walkMin: 'env. {0} min à pied', nearHint: 'Clique sur une station pour en faire ton départ.',
    estNote: 'Une partie du trajet dépasse l\'horizon des prévisions MTA : ces horaires sont estimés d\'après le réseau théorique.',
  },
  en: {
    subway: 'subway', railCount: 'LIRR / MNR', movingCount: 'moving',
    tabLines: 'Lines', tabTrip: 'Trip',
    emptyHint: 'Everything is off. Turn on the lines you care about: their trains go live.',
    all: 'All', none: 'None', railHint: 'click: one branch',
    viewPlan: 'Map', view3d: '3D', viewUnder: 'Underground', viewCab: 'Cab',
    foot: 'Subway: positions estimated from MTA arrival predictions. LIRR and MNR: GPS. Live MTA data.',
    from: 'From', to: 'To', fromPh: 'Station, address, place, neighborhood…', toPh: 'Station, address, place, neighborhood…',
    meBtn: 'I\'m here', swap: 'Swap from and to', back: '‹ Back', close: 'Close',
    hint: 'Drag: rotate and tilt · Shift + drag: pan',
    otherTrain: 'Another train', leaveCab: 'Leave the cab', collapse: 'Collapse / expand',
    tripIntro: 'Pick a start and an end: a subway, LIRR or Metro-North station, or an address, landmark, shop or neighborhood. Walking is counted at both ends; the next trains appear with a countdown, from live MTA predictions.',
    atPlatform: 'boarding', leaveIn: 'Leave in {0} min', leaveNow: 'Leave now', run: 'Run!', tooLate: 'Too tight',
    sameStation: 'Departure and arrival are the same station.', loadingPred: 'Loading MTA predictions…',
    noTrip: 'No route found between these two stations, even on the scheduled network.',
    nextCatch: 'Next train you can catch', arrival: 'arrives', dep: 'Departs', minTrip: '{0} min ride',
    walkTo: 'Walk to the station:', departures: 'Next departures', oneTransfer: '1 transfer', direct: 'direct',
    towards: 'towards', stops: '{0} stops in between', noStop: 'non-stop',
    changeSame: 'Same-station transfer · {0} min until the next train',
    changeWalk: 'Walk to {0} ({1} min) · {2} min until the next train',
    replay: 'Replay the trip', seeTrain: 'Follow the train',
    geoNo: 'Your browser does not share your location.', geoFar: 'You seem far from the New York network.',
    geoDenied: 'Location access denied: allow it in your browser.', geoErr: 'Location not available right now.',
    geoFound: 'Nearest station: {0}, {1} m away (about {2} min walk).',
    noCabTrain: 'No moving train near the map center', lightFirst: 'Turn on a subway line first',
    trainNo: 'train', moving: 'moving', nextStops: 'Next stops', noPred: 'No prediction',
    cabView: 'Cab view', line: 'Line', onTime: 'on time', late: '{0} min late', early: '{0} min early',
    nextStop: 'Next stop', gpsPos: 'GPS position', nextDepartures: 'Next trains',
    noDeparture: 'No train announced', lightStation: 'Turn on a line at this station to see its trains',
    fromHere: 'Leave from here', goThere: 'Go here', stationsWord: 'stations', onLine: 'running',
    livePaused: 'Live paused: turn on a line', feedDown: 'MTA feed unreachable ({0})', connecting: 'Connecting to live MTA…',
    feedErr: '{0} feed(s) failing ({1})', liveMta: 'Live MTA', dataAge: 'data {0} s old · {1} feeds',
    alert: 'Alert', alerts: '{0} alert(s)', toggle: 'turn on / off',
    allOn: 'turn all on', allOff: 'turn all off', off: 'turn off', lang: 'FR',
    changeIn: 'Transfer inside the station ({0} min walk) · {1} min until the next train',
    transfers: '{0} transfer(s)', take: 'Take', getOffAt: 'Get off at {0}', arriveAt: 'Arrive at {0}', estimated: 'estimated time',
    walkToSt: 'Walk to {0} · {1} min', onFoot: 'On foot: about {0} min.',
    nearest: 'Stations nearest to you', walkMin: 'about {0} min walk', nearHint: 'Click a station to make it your departure.',
    estNote: 'Part of this trip is beyond the MTA prediction horizon: those times are estimated from the scheduled network.',
  },
};
let LANG = (() => {
  const q = new URLSearchParams(location.search).get('lang');
  if (q === 'fr' || q === 'en') return q;
  try { const v = localStorage.getItem('nytube.lang'); if (v === 'fr' || v === 'en') return v; } catch (e) { /* stockage indisponible */ }
  return (navigator.language || 'en').toLowerCase().startsWith('fr') ? 'fr' : 'en';
})();
function T(k, ...a) {
  const s = (I18N[LANG] && I18N[LANG][k]) ?? I18N.fr[k] ?? k;
  return s.replace(/\{(\d)\}/g, (m, i) => a[+i] ?? '');
}
// textes fixes de la page : data-i18n (texte), data-i18n-ph (placeholder), data-i18n-title (titre et aria-label)
function applyI18n() {
  document.documentElement.lang = LANG;
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = T(el.dataset.i18n); });
  document.querySelectorAll('[data-i18n-ph]').forEach((el) => { el.placeholder = T(el.dataset.i18nPh); });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => { el.title = T(el.dataset.i18nTitle); el.setAttribute('aria-label', T(el.dataset.i18nTitle)); });
}
