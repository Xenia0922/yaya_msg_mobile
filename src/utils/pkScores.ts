export type PkScoreMember = {
  id: string;
  name: string;
  avatar: string;
  value: number | null;
  team: number;
  isHost: boolean;
  rank: number;
  tied: boolean;
};

export type PkScoreSide = {
  rows: PkScoreMember[];
  total: number | null;
};

export type PkScoresResult = {
  grouped: boolean;
  canDetermineOutcome: boolean;
  members: PkScoreMember[];
  ranked: PkScoreMember[];
  red: PkScoreSide;
  blue: PkScoreSide;
  leaderValue: number;
  hostRank: number | null;
};

type RawMember = {
  id: string;
  name: string;
  avatar: string;
  value: number | null;
  team: number;
  isHost: boolean;
};

function compareMembersDesc(a: RawMember, b: RawMember): number {
  const aValid = a.value !== null;
  const bValid = b.value !== null;
  if (aValid !== bValid) return aValid ? -1 : 1;
  if (aValid && bValid && a.value !== b.value) {
    return (b.value as number) - (a.value as number);
  }
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

export function pkScores(users: Record<string, unknown>[], hostId: string): PkScoresResult {
  const cleanHostId = String(hostId || '').trim();
  const byId = new Map<string, RawMember>();

  for (const u of users) {
    if (!u) continue;
    const rawTeam = Number(u.teamNo);
    const team = rawTeam === 1 || rawTeam === 2 ? rawTeam : 0;
    const name = String(u.nickname || u.userName || u.nickName || u.name || '').trim();
    const avatar = String(u.userAvatar || u.avatar || u.headImg || u.headUrl || '').trim();
    const id = String(u.userId || u.liveId || name).trim();
    if (!id) continue;
    const n = Number(u.pkValue);
    const value =
      (typeof u.pkValue === 'number' || (typeof u.pkValue === 'string' && u.pkValue.trim())) &&
      Number.isSafeInteger(n) &&
      n >= 0
        ? n
        : null;
    const prev = byId.get(id);
    if (prev) {
      byId.set(id, {
        id,
        name: name || prev.name,
        avatar: avatar || prev.avatar,
        team: team || prev.team,
        value: u.pkValue === undefined ? prev.value : value,
        isHost: prev.isHost || Boolean(cleanHostId && id === cleanHostId),
      });
    } else {
      byId.set(id, {
        id,
        name: name || '—',
        avatar,
        team,
        value,
        isHost: Boolean(cleanHostId && id === cleanHostId),
      });
    }
  }

  const sorted = Array.from(byId.values()).sort(compareMembersDesc);
  const ranked: PkScoreMember[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const cur = sorted[i];
    const prev = i > 0 ? ranked[i - 1] : null;
    const rank = prev && prev.value === cur.value ? prev.rank : i + 1;
    ranked.push({ ...cur, rank, tied: false });
  }
  for (let i = 0; i < ranked.length; i += 1) {
    const prevSame = i > 0 && ranked[i - 1].rank === ranked[i].rank;
    const nextSame = i + 1 < ranked.length && ranked[i + 1].rank === ranked[i].rank;
    ranked[i].tied = ranked[i].value !== null && (prevSame || nextSame);
  }

  const leaderValue = ranked.length && ranked[0].value !== null ? ranked[0].value : 0;
  const hostRank = ranked.find((m) => m.isHost && m.value !== null)?.rank ?? null;
  const redTeam = cleanHostId ? byId.get(cleanHostId)?.team : undefined;

  function side(isRed: boolean): PkScoreSide {
    const rows = ranked.filter((m) => (m.team === redTeam) === isRed);
    const total =
      rows.length && rows.every((m) => m.value !== null)
        ? rows.reduce((sum, m) => sum + (m.value ?? 0), 0)
        : null;
    return { rows, total };
  }

  const red = side(true);
  const blue = side(false);
  const capacity = Math.ceil(ranked.length / 2);
  const grouped =
    (redTeam === 1 || redTeam === 2) &&
    ranked.length >= 2 &&
    ranked.length <= 6 &&
    ranked.every((m) => m.team === 1 || m.team === 2) &&
    red.rows.length <= capacity &&
    blue.rows.length <= capacity;

  const canDetermineOutcome =
    ranked.length >= 2 &&
    ranked.every((m) => m.value !== null) &&
    (grouped || ranked.every((m) => m.team === 0));

  return {
    grouped,
    canDetermineOutcome,
    members: ranked,
    ranked,
    red,
    blue,
    leaderValue,
    hostRank,
  };
}
