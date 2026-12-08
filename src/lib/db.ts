// Unified in-memory data store for all app features.
//
// The serverless runtime has no writable filesystem, so this lives in the warm
// instance and is lost on cold starts. Everything the app persists goes through
// this module — swap the backing Maps for a real database (D1, Postgres,
// Supabase) in one place when you provision one.

export type User = {
  userId: string;
  email: string;
  passwordHash: string;
  ageRange: string;
  createdAt: string;
};

export type Booking = {
  id: string;
  userId: string;
  venueId: string;
  place: string;
  date: string;
  time: string;
  createdAt: string;
};

export type Review = {
  id: string;
  venueId: string;
  userId: string;
  author: string;
  rating: number;
  comment: string;
  createdAt: string;
};

export type ChatMessage = {
  id: string;
  userId: string;
  author: string;
  text: string;
  createdAt: string;
};

export type DirectMessage = {
  id: string;
  fromUserId: string;
  toUserId: string;
  text: string;
  createdAt: string;
};

export type Report = {
  id: string;
  reporterUserId: string;
  reporterEmail: string;
  reportedUser: string;
  reason: string;
  description: string;
  createdAt: string;
};

export type Activity = {
  id: string;
  userId: string;
  action: string;
  createdAt: string;
};

export type Venue = {
  id: string;
  name: string;
  image: string;
  description: string;
  locationUrl: string;
  minAge: number;
  maxAge: number;
  activeCount: number;
  totalBookings: number;
  hasLocationsDropdown: boolean;
};

export type Donation = {
  id: string;
  userId: string;
  email: string;
  amount: number;
  method: string;
  createdAt: string;
};

type Store = {
  users: Map<string, User>;
  bookings: Map<string, Booking>;
  favorites: Map<string, Set<string>>;
  reviews: Map<string, Review>;
  chat: ChatMessage[];
  dms: DirectMessage[];
  reports: Map<string, Report>;
  activity: Activity[];
  venues: Map<string, Venue>;
  donations: Map<string, Donation>;
  nextUserSeq: number;
};

// Globals survive HMR in dev; without `globalThis` every edit resets the store.
declare global {
  // eslint-disable-next-line no-var
  var __socialCircleStore: Store | undefined;
}

function createStore(): Store {
  return {
    users: new Map(),
    bookings: new Map(),
    favorites: new Map(),
    reviews: new Map(),
    chat: [],
    dms: [],
    reports: new Map(),
    activity: [],
    venues: new Map(),
    donations: new Map(),
    nextUserSeq: 1003,
  };
}

const DEFAULT_VENUES: Venue[] = [
  { id: "mulliri", name: "Mulliri", image: "https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?auto=format&fit=crop&w=600&q=80", description: "Popular coffee hub in Tirana, perfect for remote working, fresh pastries, and social meetups.", locationUrl: "https://maps.google.com/?q=Mulliri+Tirane+Albania", minAge: 16, maxAge: 60, activeCount: 22, totalBookings: 310, hasLocationsDropdown: true },
  { id: "moncherie", name: "Moncherie", image: "https://images.unsplash.com/photo-1442512595331-e89e73853f31?auto=format&fit=crop&w=600&q=80", description: "Cozy, vibrant espresso bar franchise loved by students and young professionals across Tirana.", locationUrl: "https://maps.google.com/?q=MonCherie+Tirane+Albania", minAge: 18, maxAge: 35, activeCount: 18, totalBookings: 245, hasLocationsDropdown: true },
  { id: "sophie", name: "Sophie", image: "https://images.unsplash.com/photo-1554118811-1e0d58224f24?auto=format&fit=crop&w=600&q=80", description: "Charming lounge bar and caffe offer sweet treats and vibrant social atmospheres.", locationUrl: "https://maps.google.com/?q=Sophie+Caffe+Tirane+Albania", minAge: 18, maxAge: 45, activeCount: 15, totalBookings: 189, hasLocationsDropdown: true },
  { id: "le-cheateau", name: "Le Chateau", image: "https://images.unsplash.com/photo-1510812431401-41d2bd2722f3?auto=format&fit=crop&w=600&q=80", description: "Elegant lounge environment featuring fine drinks, signature cocktails, and relaxed vibes.", locationUrl: "https://maps.google.com/?q=Le+Chateau+Tirane+Albania", minAge: 21, maxAge: 65, activeCount: 27, totalBookings: 412, hasLocationsDropdown: false },
  { id: "millenium-garden", name: "Millenium Garden", image: "https://dynamic-media-cdn.tripadvisor.com/media/photo-o/2f/3f/36/d5/caption.jpg?w=900&h=-1&s=1", description: "Spacious outdoor terrace garden bar along Pedonalja, ideal for large gatherings.", locationUrl: "https://maps.google.com/?q=Millennium+Garden+Tirane+Albania", minAge: 18, maxAge: 70, activeCount: 34, totalBookings: 520, hasLocationsDropdown: false },
  { id: "my-way", name: "My Way - Liqeni Artificial Tirane", image: "https://images.unsplash.com/photo-1517457373958-b7bdd4587205?auto=format&fit=crop&w=600&q=80", description: "Scenic bar right by Tirana Artificial Lake, offering panoramic water views and great cocktails.", locationUrl: "https://maps.google.com/?q=My+Way+Liqeni+Artificial+Tirane+Albania", minAge: 20, maxAge: 50, activeCount: 31, totalBookings: 380, hasLocationsDropdown: false },
  { id: "komiteti", name: "Komiteti", image: "https://images.unsplash.com/photo-1514933651103-005eec06c04b?auto=format&fit=crop&w=600&q=80", description: "Famous Kafe-Muzeum known for vintage Albanian culture, traditional raki, and artistic community.", locationUrl: "https://maps.google.com/?q=Komiteti+Kafe+Muzeum+Tirane+Albania", minAge: 21, maxAge: 55, activeCount: 25, totalBookings: 298, hasLocationsDropdown: false },
];

// Every address in this set has full admin privileges. Add more here and the
// isAdminEmail() helper (plus every route that uses it) picks them up with no
// further wiring.
const ADMIN_EMAILS: ReadonlySet<string> = new Set([
  "admin@socialcircle.al",
  "mexhidara1@gmail.com",
]);

export function isAdminEmail(email: string | undefined | null): boolean {
  return !!email && ADMIN_EMAILS.has(email.toLowerCase());
}

// Pre-computed SHA-256('sc:' || password) hashes so the admins are seeded
// synchronously on module load. Without this the auth check could race the
// async hash and reject a correct password on the very first request.
type AdminSeed = { userId: string; email: string; passwordHash: string };
const ADMIN_SEEDS: AdminSeed[] = [
  {
    userId: "USR-ADMIN",
    email: "admin@socialcircle.al",
    // SHA-256('sc:Admin2016')
    passwordHash: "f34fa0e07848b4a33ef8e1649cc12ee8a28b007820fe7fcfe35ae4ac36441d5b",
  },
  {
    userId: "USR-ADMIN-2",
    email: "mexhidara1@gmail.com",
    // SHA-256('sc:Karomio123!')
    passwordHash: "1a3753f3649f0bacd4344ef210fd1c705d1c990ef57deb5e18c732db5768cc7c",
  },
];

const store: Store = globalThis.__socialCircleStore ?? createStore();
if (!globalThis.__socialCircleStore) {
  globalThis.__socialCircleStore = store;
  seedAdmins();
  for (const v of DEFAULT_VENUES) store.venues.set(v.id, { ...v });
}

function seedAdmins(): void {
  for (const seed of ADMIN_SEEDS) {
    const existing = Array.from(store.users.values()).find((u) => u.email === seed.email);
    if (existing) continue;
    const admin: User = {
      userId: seed.userId,
      email: seed.email,
      passwordHash: seed.passwordHash,
      ageRange: "25-30",
      createdAt: new Date().toISOString(),
    };
    store.users.set(admin.userId, admin);
  }
}

function id(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const PBKDF2_ITERATIONS = 600_000;
const PBKDF2_SALT_BYTES = 16;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const encoder = new TextEncoder();

// Opaque session tokens issued at sign-in. Clients hold only the token, so a
// guessable user id can no longer act as a credential.
const sessions = new Map<string, { userId: string; expiresAt: number }>();

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function derivePbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    256,
  );
  return toHex(new Uint8Array(bits));
}

// Stored format: pbkdf2$<iterations>$<saltHex>$<hashHex>
async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(PBKDF2_SALT_BYTES));
  const digest = await derivePbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toHex(salt)}$${digest}`;
}

// Accounts created before salted hashing (including the seeded admins) hold an
// unsalted SHA-256 digest. They still verify and are re-hashed on sign-in.
async function legacyDigest(password: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(`sc:${password}`));
  return toHex(new Uint8Array(digest));
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts[0] === "pbkdf2" && parts.length === 4) {
    const iterations = Number.parseInt(parts[1], 10);
    if (!Number.isFinite(iterations) || iterations < 1) return false;
    const derived = await derivePbkdf2(password, fromHex(parts[2]), iterations);
    return constantTimeEqual(derived, parts[3]);
  }
  return constantTimeEqual(await legacyDigest(password), stored);
}

export const db = {
  findUserByEmail(email: string): User | undefined {
    return Array.from(store.users.values()).find((u) => u.email === email);
  },

  async createUser(email: string, password: string, ageRange: string): Promise<User> {
    const user: User = {
      userId: `USR-${store.nextUserSeq++}`,
      email,
      passwordHash: await hashPassword(password),
      ageRange,
      createdAt: new Date().toISOString(),
    };
    store.users.set(user.userId, user);
    return user;
  },

  async authenticate(email: string, password: string): Promise<User | null> {
    const user = this.findUserByEmail(email);
    if (!user) return null;
    if (!(await verifyPassword(password, user.passwordHash))) return null;
    if (!user.passwordHash.startsWith("pbkdf2$")) {
      user.passwordHash = await hashPassword(password);
    }
    return user;
  },

  createSession(userId: string): string {
    const token = crypto.randomUUID();
    sessions.set(token, { userId, expiresAt: Date.now() + SESSION_TTL_MS });
    return token;
  },

  resolveSession(token: string): string | null {
    const session = sessions.get(token);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      sessions.delete(token);
      return null;
    }
    return session.userId;
  },

  getUser(userId: string): User | undefined {
    return store.users.get(userId);
  },

  updateUser(userId: string, patch: Partial<Pick<User, "email" | "ageRange">>): User | undefined {
    const user = store.users.get(userId);
    if (!user) return undefined;
    if (patch.email !== undefined) user.email = patch.email;
    if (patch.ageRange !== undefined) user.ageRange = patch.ageRange;
    return user;
  },

  async updateUserPassword(userId: string, password: string): Promise<User | undefined> {
    const user = store.users.get(userId);
    if (!user) return undefined;
    user.passwordHash = await hashPassword(password);
    return user;
  },

  deleteUser(userId: string): void {
    store.users.delete(userId);
    for (const [token, session] of sessions) if (session.userId === userId) sessions.delete(token);
    store.favorites.delete(userId);
    for (const [k, b] of store.bookings) if (b.userId === userId) store.bookings.delete(k);
    for (const [k, r] of store.reviews) if (r.userId === userId) store.reviews.delete(k);
    for (const [k, r] of store.reports) if (r.reporterUserId === userId) store.reports.delete(k);
    store.chat = store.chat.filter((m) => m.userId !== userId);
    store.dms = store.dms.filter((m) => m.fromUserId !== userId && m.toUserId !== userId);
    store.activity = store.activity.filter((a) => a.userId !== userId);
  },

  listBookings(userId: string): Booking[] {
    return Array.from(store.bookings.values())
      .filter((b) => b.userId === userId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },

  addBooking(input: Omit<Booking, "id" | "createdAt">): Booking {
    const booking: Booking = { ...input, id: id("BK"), createdAt: new Date().toISOString() };
    store.bookings.set(booking.id, booking);
    return booking;
  },

  allBookings(): Booking[] {
    return Array.from(store.bookings.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
  },

  listFavorites(userId: string): string[] {
    return Array.from(store.favorites.get(userId) ?? []);
  },

  toggleFavorite(userId: string, venueId: string): string[] {
    let set = store.favorites.get(userId);
    if (!set) {
      set = new Set();
      store.favorites.set(userId, set);
    }
    if (set.has(venueId)) set.delete(venueId);
    else set.add(venueId);
    return Array.from(set);
  },

  listReviews(venueId?: string): Review[] {
    const all = Array.from(store.reviews.values());
    return (venueId ? all.filter((r) => r.venueId === venueId) : all).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
  },

  addReview(input: Omit<Review, "id" | "createdAt">): Review {
    const review: Review = { ...input, id: id("RV"), createdAt: new Date().toISOString() };
    store.reviews.set(review.id, review);
    return review;
  },

  listChat(limit = 100): ChatMessage[] {
    return store.chat.slice(-limit);
  },

  addChat(input: Omit<ChatMessage, "id" | "createdAt">): ChatMessage {
    const msg: ChatMessage = { ...input, id: id("CM"), createdAt: new Date().toISOString() };
    store.chat.push(msg);
    if (store.chat.length > 500) store.chat.splice(0, store.chat.length - 500);
    return msg;
  },

  countChatForUser(userId: string): number {
    return store.chat.filter((m) => m.userId === userId).length;
  },

  listDMs(userIdA: string, userIdB: string): DirectMessage[] {
    return store.dms
      .filter(
        (m) =>
          (m.fromUserId === userIdA && m.toUserId === userIdB) ||
          (m.fromUserId === userIdB && m.toUserId === userIdA),
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },

  addDM(input: Omit<DirectMessage, "id" | "createdAt">): DirectMessage {
    const msg: DirectMessage = { ...input, id: id("DM"), createdAt: new Date().toISOString() };
    store.dms.push(msg);
    if (store.dms.length > 1000) store.dms.splice(0, store.dms.length - 1000);
    return msg;
  },

  listReports(): Report[] {
    return Array.from(store.reports.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
  },

  addReport(input: Omit<Report, "id" | "createdAt">): Report {
    const report: Report = { ...input, id: id("REP"), createdAt: new Date().toISOString() };
    store.reports.set(report.id, report);
    return report;
  },

  listActivity(userId: string, limit = 50): Activity[] {
    return store.activity.filter((a) => a.userId === userId).slice(-limit);
  },

  addActivity(userId: string, action: string): Activity {
    const entry: Activity = {
      id: id("AC"),
      userId,
      action,
      createdAt: new Date().toISOString(),
    };
    store.activity.push(entry);
    if (store.activity.length > 2000) store.activity.splice(0, store.activity.length - 2000);
    return entry;
  },

  // ── Admin-side mutations ──
  deleteChatMessage(messageId: string): boolean {
    const before = store.chat.length;
    store.chat = store.chat.filter((m) => m.id !== messageId);
    return store.chat.length !== before;
  },

  deleteDM(messageId: string): boolean {
    const before = store.dms.length;
    store.dms = store.dms.filter((m) => m.id !== messageId);
    return store.dms.length !== before;
  },

  deleteReport(reportId: string): boolean {
    return store.reports.delete(reportId);
  },

  listAllDMs(): DirectMessage[] {
    return [...store.dms].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  // ── Venues ──
  listVenues(): Venue[] {
    return Array.from(store.venues.values());
  },

  getVenue(venueId: string): Venue | undefined {
    return store.venues.get(venueId);
  },

  addVenue(input: Omit<Venue, "id"> & { id?: string }): Venue {
    const venueId =
      input.id ||
      input.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") ||
      id("V");
    const venue: Venue = {
      id: venueId,
      name: input.name,
      image: input.image,
      description: input.description,
      locationUrl: input.locationUrl,
      minAge: input.minAge,
      maxAge: input.maxAge,
      activeCount: input.activeCount,
      totalBookings: input.totalBookings,
      hasLocationsDropdown: input.hasLocationsDropdown,
    };
    store.venues.set(venue.id, venue);
    return venue;
  },

  updateVenue(venueId: string, patch: Partial<Omit<Venue, "id">>): Venue | undefined {
    const venue = store.venues.get(venueId);
    if (!venue) return undefined;
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) (venue as unknown as Record<string, unknown>)[k] = v;
    }
    return venue;
  },

  deleteVenue(venueId: string): boolean {
    return store.venues.delete(venueId);
  },

  // ── Donations ──
  listDonations(): Donation[] {
    return Array.from(store.donations.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
  },

  addDonation(input: Omit<Donation, "id" | "createdAt">): Donation {
    const donation: Donation = {
      ...input,
      id: id("DN"),
      createdAt: new Date().toISOString(),
    };
    store.donations.set(donation.id, donation);
    return donation;
  },

  deleteDonation(donationId: string): boolean {
    return store.donations.delete(donationId);
  },
};

export function publicUser(user: User): Omit<User, "passwordHash"> {
  const { passwordHash: _ph, ...rest } = user;
  return rest;
}
