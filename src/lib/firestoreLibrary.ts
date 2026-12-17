import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type { HistoryItem, Playlist, RadioStation, RepeatMode, Track } from '../types/music';

function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  return cleaned || `item_${Date.now()}`;
}

export interface UserPreferences {
  volume: number;
  shuffle: boolean;
  repeatMode: RepeatMode;
  spotifyUserId?: string;
  spotifyDisplayName?: string;
}

export async function ensureUserProfile(
  uid: string,
  displayName: string,
): Promise<UserPreferences | null> {
  const safeUid = sanitizeId(uid);
  const userPath = `users/${safeUid}`;
  const ref = doc(db, 'users', safeUid);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: safeUid,
        displayName: (displayName || 'Oyente').slice(0, 120),
        volume: 0.78,
        shuffle: false,
        repeatMode: 'off',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return { volume: 0.78, shuffle: false, repeatMode: 'off' };
    }
    const data = snap.data();
    return {
      volume: typeof data['volume'] === 'number' ? data['volume'] : 0.78,
      shuffle: Boolean(data['shuffle']),
      repeatMode:
        data['repeatMode'] === 'all' || data['repeatMode'] === 'one'
          ? data['repeatMode']
          : 'off',
      spotifyUserId: typeof data['spotifyUserId'] === 'string' ? data['spotifyUserId'] : undefined,
      spotifyDisplayName:
        typeof data['spotifyDisplayName'] === 'string' ? data['spotifyDisplayName'] : undefined,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userPath);
  }
}

export async function updateUserPreferences(
  uid: string,
  prefs: Partial<UserPreferences> & { displayName?: string },
): Promise<void> {
  const safeUid = sanitizeId(uid);
  const userPath = `users/${safeUid}`;
  const ref = doc(db, 'users', safeUid);
  const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (typeof prefs.displayName === 'string' && prefs.displayName.trim()) {
    payload['displayName'] = prefs.displayName.trim().slice(0, 120);
  }
  if (typeof prefs.volume === 'number') {
    payload['volume'] = Math.max(0, Math.min(1, prefs.volume));
  }
  if (typeof prefs.shuffle === 'boolean') {
    payload['shuffle'] = prefs.shuffle;
  }
  if (prefs.repeatMode) {
    payload['repeatMode'] = prefs.repeatMode;
  }
  if (typeof prefs.spotifyUserId === 'string' && prefs.spotifyUserId.trim()) {
    payload['spotifyUserId'] = prefs.spotifyUserId.trim().slice(0, 128);
  }
  if (typeof prefs.spotifyDisplayName === 'string' && prefs.spotifyDisplayName.trim()) {
    payload['spotifyDisplayName'] = prefs.spotifyDisplayName.trim().slice(0, 120);
  }
  try {
    await updateDoc(ref, payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, userPath);
  }
}

export async function loadUserLibrary(uid: string): Promise<{
  playlists: Playlist[];
  savedTracks: Track[];
  favoriteIds: string[];
  favoriteRadios: RadioStation[];
  history: HistoryItem[];
}> {
  const safeUid = sanitizeId(uid);
  const playlistsPath = `users/${safeUid}/playlists`;
  const tracksPath = `users/${safeUid}/savedTracks`;
  const historyPath = `users/${safeUid}/history`;
  const radiosPath = `users/${safeUid}/favoriteRadios`;

  let playlists: Playlist[] = [];
  let savedTracks: Track[] = [];
  let favoriteIds: string[] = [];
  let favoriteRadios: RadioStation[] = [];
  let history: HistoryItem[] = [];

  try {
    const pSnap = await getDocs(
      query(collection(db, playlistsPath), where('ownerId', '==', safeUid), limit(60)),
    );
    playlists = pSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: String(data['id'] || d.id),
        name: String(data['name'] || 'Lista'),
        description: String(data['description'] || ''),
        coverUrl: String(data['coverUrl'] || ''),
        source: data['source'] === 'spotify' ? 'spotify' : 'local',
        spotifyId: typeof data['spotifyId'] === 'string' ? data['spotifyId'] : undefined,
        spotifyOwner: typeof data['spotifyOwner'] === 'string' ? data['spotifyOwner'] : undefined,
        trackIds: Array.isArray(data['trackIds']) ? (data['trackIds'] as string[]) : [],
        createdAtMs:
          data['createdAt'] && typeof data['createdAt'].toMillis === 'function'
            ? data['createdAt'].toMillis()
            : Date.now(),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, playlistsPath);
  }

  try {
    const tSnap = await getDocs(
      query(collection(db, tracksPath), where('ownerId', '==', safeUid), limit(250)),
    );
    savedTracks = tSnap.docs.map((d) => {
      const data = d.data();
      if (data['isFavorite'] === true) {
        favoriteIds.push(String(data['id'] || d.id));
      }
      return {
        id: String(data['id'] || d.id),
        title: String(data['title'] || 'Pista'),
        artist: String(data['artist'] || 'Artista'),
        album: String(data['album'] || 'Álbum'),
        durationMs: Number(data['durationMs'] || 180000),
        coverUrl: String(data['coverUrl'] || ''),
        previewUrl: typeof data['previewUrl'] === 'string' ? data['previewUrl'] : undefined,
        spotifyUri: typeof data['spotifyUri'] === 'string' ? data['spotifyUri'] : undefined,
        genre: typeof data['genre'] === 'string' ? data['genre'] : 'Música',
        source: data['source'] === 'spotify' ? 'spotify' : 'catalog',
        bpm: typeof data['bpm'] === 'number' ? data['bpm'] : 110,
        keyIndex: typeof data['keyIndex'] === 'number' ? data['keyIndex'] : 0,
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, tracksPath);
  }

  try {
    const hSnap = await getDocs(
      query(
        collection(db, historyPath),
        where('ownerId', '==', safeUid),
        orderBy('playedAt', 'desc'),
        limit(40),
      ),
    );
    history = hSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: String(data['id'] || d.id),
        trackId: String(data['trackId'] || ''),
        title: String(data['title'] || ''),
        artist: String(data['artist'] || ''),
        coverUrl: String(data['coverUrl'] || ''),
        playedAtMs:
          data['playedAt'] && typeof data['playedAt'].toMillis === 'function'
            ? data['playedAt'].toMillis()
            : Date.now(),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, historyPath);
  }

  try {
    const rSnap = await getDocs(
      query(collection(db, radiosPath), where('ownerId', '==', safeUid), limit(80)),
    );
    favoriteRadios = rSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: String(data['id'] || d.id),
        name: String(data['name'] || 'Emisora'),
        streamUrl: String(data['streamUrl'] || ''),
        coverUrl: String(data['coverUrl'] || ''),
        country: String(data['country'] || 'España'),
        countryCode: String(data['countryCode'] || 'ES'),
        tags: Array.isArray(data['tags']) ? (data['tags'] as string[]).slice(0, 5) : [],
        bitrate: typeof data['bitrate'] === 'number' ? data['bitrate'] : 128,
        codec: String(data['codec'] || 'MP3'),
        homepage: typeof data['homepage'] === 'string' ? data['homepage'] : undefined,
        dialLabel: typeof data['dialLabel'] === 'string' ? data['dialLabel'] : undefined,
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, radiosPath);
  }

  return { playlists, savedTracks, favoriteIds, favoriteRadios, history };
}

export async function savePlaylistToFirestore(uid: string, playlist: Playlist): Promise<void> {
  const safeUid = sanitizeId(uid);
  const safeId = sanitizeId(playlist.id);
  const path = `users/${safeUid}/playlists/${safeId}`;
  const ref = doc(db, 'users', safeUid, 'playlists', safeId);

  const boundedTrackIds = playlist.trackIds.slice(0, 200).map(sanitizeId);
  try {
    const existingSnap = await getDoc(ref);
    if (existingSnap.exists()) {
      const updatePayload: Record<string, unknown> = {
        name: playlist.name.slice(0, 140) || 'Mi lista',
        description: playlist.description.slice(0, 500),
        coverUrl: playlist.coverUrl.slice(0, 500),
        trackIds: boundedTrackIds,
        updatedAt: serverTimestamp(),
      };
      if (playlist.spotifyOwner) {
        updatePayload['spotifyOwner'] = playlist.spotifyOwner.slice(0, 120);
      }
      await updateDoc(ref, updatePayload);
    } else {
      const createPayload: Record<string, unknown> = {
        id: safeId,
        ownerId: safeUid,
        name: playlist.name.slice(0, 140) || 'Mi lista',
        description: playlist.description.slice(0, 500),
        coverUrl: playlist.coverUrl.slice(0, 500),
        source: playlist.source,
        trackIds: boundedTrackIds,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (playlist.spotifyId) createPayload['spotifyId'] = playlist.spotifyId.slice(0, 128);
      if (playlist.spotifyOwner) createPayload['spotifyOwner'] = playlist.spotifyOwner.slice(0, 120);
      await setDoc(ref, createPayload);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deletePlaylistFromFirestore(uid: string, playlistId: string): Promise<void> {
  const safeUid = sanitizeId(uid);
  const safeId = sanitizeId(playlistId);
  const path = `users/${safeUid}/playlists/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', safeUid, 'playlists', safeId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function saveTrackToFirestore(
  uid: string,
  track: Track,
  isFavorite: boolean,
): Promise<void> {
  const safeUid = sanitizeId(uid);
  const safeId = sanitizeId(track.id);
  const path = `users/${safeUid}/savedTracks/${safeId}`;
  const ref = doc(db, 'users', safeUid, 'savedTracks', safeId);

  try {
    const existingSnap = await getDoc(ref);
    if (existingSnap.exists()) {
      const updatePayload: Record<string, unknown> = {
        title: track.title.slice(0, 200),
        artist: track.artist.slice(0, 200),
        album: track.album.slice(0, 200),
        durationMs: Math.min(3600000, Math.max(1000, track.durationMs)),
        coverUrl: track.coverUrl.slice(0, 500),
        isFavorite,
        bpm: Math.min(240, Math.max(40, track.bpm || 110)),
        keyIndex: Math.min(24, Math.max(0, track.keyIndex || 0)),
        updatedAt: serverTimestamp(),
      };
      if (track.previewUrl) updatePayload['previewUrl'] = track.previewUrl.slice(0, 500);
      if (track.spotifyUri) updatePayload['spotifyUri'] = track.spotifyUri.slice(0, 200);
      if (track.genre) updatePayload['genre'] = track.genre.slice(0, 80);
      await updateDoc(ref, updatePayload);
    } else {
      const createPayload: Record<string, unknown> = {
        id: safeId,
        ownerId: safeUid,
        title: track.title.slice(0, 200),
        artist: track.artist.slice(0, 200),
        album: track.album.slice(0, 200),
        durationMs: Math.min(3600000, Math.max(1000, track.durationMs)),
        coverUrl: track.coverUrl.slice(0, 500),
        isFavorite,
        source: track.source,
        bpm: Math.min(240, Math.max(40, track.bpm || 110)),
        keyIndex: Math.min(24, Math.max(0, track.keyIndex || 0)),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (track.previewUrl) createPayload['previewUrl'] = track.previewUrl.slice(0, 500);
      if (track.spotifyUri) createPayload['spotifyUri'] = track.spotifyUri.slice(0, 200);
      if (track.genre) createPayload['genre'] = track.genre.slice(0, 80);
      await setDoc(ref, createPayload);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function recordHistoryToFirestore(uid: string, item: HistoryItem): Promise<void> {
  const safeUid = sanitizeId(uid);
  const safeId = sanitizeId(item.id);
  const path = `users/${safeUid}/history/${safeId}`;
  const ref = doc(db, 'users', safeUid, 'history', safeId);
  try {
    await setDoc(ref, {
      id: safeId,
      ownerId: safeUid,
      trackId: sanitizeId(item.trackId),
      title: item.title.slice(0, 200),
      artist: item.artist.slice(0, 200),
      coverUrl: item.coverUrl.slice(0, 500),
      playedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function saveFavoriteRadioToFirestore(
  uid: string,
  station: RadioStation,
): Promise<void> {
  const safeUid = sanitizeId(uid);
  const safeId = sanitizeId(station.id);
  const path = `users/${safeUid}/favoriteRadios/${safeId}`;
  const ref = doc(db, 'users', safeUid, 'favoriteRadios', safeId);

  const boundedTags = (station.tags || [])
    .map((t) => String(t).trim().slice(0, 50))
    .filter(Boolean)
    .slice(0, 5);

  try {
    const existingSnap = await getDoc(ref);
    if (existingSnap.exists()) {
      const updatePayload: Record<string, unknown> = {
        name: (station.name || 'Emisora').slice(0, 140),
        streamUrl: station.streamUrl.slice(0, 800),
        coverUrl: (station.coverUrl || '').slice(0, 500),
        country: (station.country || 'España').slice(0, 80),
        countryCode: (station.countryCode || 'ES').slice(0, 8),
        tags: boundedTags,
        bitrate: Math.min(1024, Math.max(0, Number(station.bitrate) || 128)),
        codec: (station.codec || 'MP3').slice(0, 24),
        updatedAt: serverTimestamp(),
      };
      if (station.homepage) updatePayload['homepage'] = station.homepage.slice(0, 300);
      if (station.dialLabel) updatePayload['dialLabel'] = station.dialLabel.slice(0, 200);
      await updateDoc(ref, updatePayload);
    } else {
      const createPayload: Record<string, unknown> = {
        id: safeId,
        ownerId: safeUid,
        name: (station.name || 'Emisora').slice(0, 140),
        streamUrl: station.streamUrl.slice(0, 800),
        coverUrl: (station.coverUrl || '').slice(0, 500),
        country: (station.country || 'España').slice(0, 80),
        countryCode: (station.countryCode || 'ES').slice(0, 8),
        tags: boundedTags,
        bitrate: Math.min(1024, Math.max(0, Number(station.bitrate) || 128)),
        codec: (station.codec || 'MP3').slice(0, 24),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (station.homepage) createPayload['homepage'] = station.homepage.slice(0, 300);
      if (station.dialLabel) createPayload['dialLabel'] = station.dialLabel.slice(0, 200);
      await setDoc(ref, createPayload);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteFavoriteRadioFromFirestore(
  uid: string,
  stationId: string,
): Promise<void> {
  const safeUid = sanitizeId(uid);
  const safeId = sanitizeId(stationId);
  const path = `users/${safeUid}/favoriteRadios/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', safeUid, 'favoriteRadios', safeId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
