// Shape of GET /api/snapshot from the HA-G2 bridge.
export interface Room { id: string; label: string; temp: number | null; humidity: number | null; target: number | null; action: string | null; mode?: string | null }
export interface Control { id: string; label: string; domain: string; on: boolean | null; available: boolean }
export interface Snapshot {
  ts: number;
  online: boolean;
  timezone: string | null;
  weather: { cond: string; temp: number | null; unit: string; humidity: number | null; hi: number | null; lo: number | null } | null;
  indoor: { temp: number | null; humidity: number | null; unit: string };
  rooms: Room[];
  energy: { power: number | null; solar: number | null; today: number | null; history: (number | null)[]; solarHistory: (number | null)[]; powerMax: number };
  security: {
    alarm: string | null; armed: boolean; openCount: number; camera: string | null; cameras: { id: string; label: string }[];
    locks: { id: string; label: string; locked: boolean; state: string }[];
    openings: { id: string; label: string; open: boolean; kind: string }[];
  };
  people: { label: string; home: boolean; zone: string }[];
  controls: Control[];
  lightsOn: number;
  alerts: string[];
}
