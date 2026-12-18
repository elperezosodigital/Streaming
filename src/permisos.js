// Permisos por biblioteca: el administrador escoge qué bibliotecas ve cada persona (por ejemplo, que los
// primos vean Películas y Música pero no «Videos de la familia»). Se guarda en el usuario como `libs`:
// sin `libs` ve todas (como siempre); con `libs` ve solo esas. Funciona además del perfil infantil:
// primero se quitan las bibliotecas que no le tocan y después, si es niño, lo que no es para su edad.
// Lo que no le toca no existe para esa persona: no sale en /api/library y el video, la portada o la
// descarga responden 404 (igual que hace src/ninos.js).
'use strict';

// null = todas; Set de ids = solo esas.
function allowedLibs(user) {
  if (!user || user.admin || !Array.isArray(user.libs)) return null;
  return new Set(user.libs);
}

function canSeeItem(item, allowed) {
  if (!allowed || !item) return true;
  return allowed.has(item.libraryId);
}

// La serie se ve si está en una biblioteca permitida.
function canSeeShow(show, allowed) {
  if (!allowed || !show) return true;
  return allowed.has(show.libraryId);
}

function filterLibrary({ items, shows }, allowed) {
  if (!allowed) return { items, shows };
  return { items: items.filter((it) => allowed.has(it.libraryId)), shows: shows.filter((s) => allowed.has(s.libraryId)) };
}

// Limpia la lista que manda el administrador: solo ids de bibliotecas que existen. null = todas.
function cleanLibs(value, libraries) {
  if (value === null || value === undefined || value === 'todas') return null;
  if (!Array.isArray(value)) throw Object.assign(new Error('Lista de bibliotecas no válida'), { status: 400 });
  const ids = new Set(libraries.map((l) => l.id));
  const list = [...new Set(value.filter((id) => ids.has(id)))];
  return list.length === libraries.length ? null : list;
}

module.exports = { allowedLibs, canSeeItem, canSeeShow, filterLibrary, cleanLibs };
