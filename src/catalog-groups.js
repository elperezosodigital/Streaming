// Agrupación de audio sobre los ítems autorizados. No contiene ni expone rutas del disco.
'use strict';
const crypto = require('node:crypto');
const { compare } = require('../public/catalog-index');
const clean = v => typeof v === 'string' && v.trim() ? v.trim() : null;
const folderParts = track => (clean(track.folder) || '').split(' / ').filter(Boolean);
const artistOf = track => clean(track.albumArtist) || clean(track.artist) ||
  folderParts(track).slice(0, -1).join(' / ') || 'Artista desconocido';
const albumOf = track => clean(track.album) || folderParts(track).at(-1) || 'Sin álbum';
const keyOf = v => v.toLowerCase();
const groupId = (type, parts) => type + '_' + crypto.createHash('sha256').update(JSON.stringify(parts)).digest('base64url');
const albumIdOf = track => groupId('album', clean(track.album) ?
  ['tag', keyOf(artistOf(track)), keyOf(albumOf(track))] :
  ['folder', track.libraryId || '', clean(track.folder) || '', keyOf(artistOf(track)), keyOf(albumOf(track))]);
const trackOrder = (a, b) => (a.disc ?? 1) - (b.disc ?? 1) || (a.track ?? 9999) - (b.track ?? 9999) ||
  compare(a.title || '', b.title || '') || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
function createMusicGroups(music) {
  const albums = new Map(), artists = new Map();
  for (const track of music) {
    const artist = artistOf(track), title = albumOf(track);
    const ak = keyOf(artist);
    const artistId = groupId('artist', [ak]), id = albumIdOf(track);
    let ar = artists.get(artistId);
    if (!ar) artists.set(artistId, ar = { id: artistId, kind: 'artist', name: artist, tracks: [], albumIds: new Set() });
    let al = albums.get(id);
    if (!al) albums.set(id, al = { id, kind: 'album', title, artist, artistId, tracks: [] });
    ar.tracks.push(track); ar.albumIds.add(id); al.tracks.push(track);
  }
  const inLibrary = (tracks, library) => library ? tracks.filter(t => t.libraryId === library) : tracks;
  function summarize(group, library) {
    const tracks = inLibrary(group.tracks, library);
    if (!tracks.length) return null;
    let cover = tracks[0], mtime = 0, year = null;
    const albumIds = group.kind === 'artist' && library ? new Set() : null;
    for (const t of tracks) {
      if (trackOrder(t, cover) < 0) cover = t;
      mtime = Math.max(mtime, t.mtime || 0);
      if (t.year != null && (year === null || t.year < year)) year = t.year;
      if (albumIds) albumIds.add(albumIdOf(t));
    }
    // Derivar letras/nombres/arte exclusivamente de las pistas visibles para la biblioteca solicitada.
    const common = { id: group.id, kind: group.kind, coverId: cover.id, trackCount: tracks.length, mtime };
    return group.kind === 'album' ? { ...common, title: albumOf(cover), artist: artistOf(cover),
      artistId: group.artistId, year, atmos:tracks.some(t=>t.atmos===true) } : { ...common, name: artistOf(cover), albumCount: (albumIds || group.albumIds).size };
  }
  function get(id) { return albums.get(id) || artists.get(id); }
  return {
    // accepts: si se da, sólo grupos con alguna pista visible que lo cumpla (p. ej. un género).
    list(view, library, artistId, accepts = null) {
      const source = view === 'albums' ? albums : artists;
      const artist = artistId ? artists.get(artistId) : null;
      if (artistId && !artist) return [];
      const groups = artist ? [...artist.albumIds].map(id => albums.get(id)) : source.values();
      return Array.from(groups).filter(g => !accepts || inLibrary(g.tracks, library).some(accepts)).map(g => summarize(g, library)).filter(Boolean);
    },
    detail(id, library) { const group = get(id); return group ? summarize(group, library) : null; },
    albumFor(track, library) { const group = albums.get(albumIdOf(track)); return group ? summarize(group, library) : null; },
    tracks(id, library) { const group = get(id); return group ? inLibrary(group.tracks, library) : []; }
  };
}
module.exports = { createMusicGroups, trackOrder, artistOf, albumOf };
