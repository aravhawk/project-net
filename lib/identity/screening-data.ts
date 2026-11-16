/**
 * Data for name and handle screening (SPEC §5.1). Kept apart from the logic so it can be reviewed and extended
 * without touching the matcher.
 */

/** Handles nobody may take: privileged roles, brand, and every top-level app route. */
export const RESERVED_HANDLES = new Set([
  // roles and brand
  "admin", "administrator", "admins", "founder", "founders", "cofounder", "support", "help", "helpdesk", "mod",
  "mods", "moderator", "moderators", "staff", "team", "root", "system", "sysadmin", "superuser", "owner", "ceo",
  "official", "security", "abuse", "trust", "safety", "legal", "privacy", "terms", "billing", "press", "contact",
  "postmaster", "webmaster", "hostmaster", "noreply", "no_reply", "bot", "bots", "service", "services",
  "theprojectnetwork", "theprojectz", "joinpn", "projectnetwork", "theproject", "pn", "projectz",
  // app routes and URL space
  "api", "app", "invites", "invite", "settings", "about", "home", "spaces", "space", "s", "u", "e", "p", "search",
  "notifications", "saved", "new", "compose", "join", "onboarding", "signin", "sign_in", "signup", "sign_up",
  "signout", "sign_out", "login", "logout", "register", "conduct", "terms", "privacy", "legal", "suspended", "media", "entry", "entries", "tag",
  "tags", "collections", "collection", "profile", "profiles", "me", "you", "everyone", "all", "here", "anyone",
  "feed", "explore", "discover", "following", "followers", "mentions", "new_entry", "uploads", "static", "assets",
  "public", "cdn", "www", "mail", "email", "ftp", "docs", "blog", "status", "jobs", "careers", "verify", "oauth",
  "callback", "webhooks", "webhook", "cron", "health", "robots", "sitemap", "favicon", "manifest",
  // placeholders
  "null", "undefined", "none", "anonymous", "anon", "deleted", "unknown", "guest", "user", "users", "member",
  "members", "test", "testing", "example", "demo", "network", "project", "projects", "research", "clerk",
  "github", "orcid", "google",
]);

/** A handle containing one of these as a whole underscore-delimited part reads as an official account. */
export const RESERVED_PARTS = new Set([
  "admin", "administrator", "founder", "support", "staff", "official", "moderator", "system", "root", "security",
]);

/**
 * Tokens that collide with profanity but are real names, places, or common words.
 * Entries are matched against the whole token after lowercasing, diacritic folding and apostrophe removal.
 */
export const ALLOWED_TOKENS = new Set([
  // Given names and surnames that read as profanity to a naive filter
  "dick", "dicks", "dickinson", "dickson", "dickerson", "dickey", "dickman", "dickens", "dickie", "dickinsen",
  "cockburn", "cockerell", "cocker", "hancock", "hitchcock", "peacock", "babcock", "woodcock", "willcock",
  "wilcock", "alcock", "bundercock", "cox", "fuk", "fuks", "lund", "lundgren", "lundberg", "lundqvist",
  "hoar", "hoare", "hoard", "butts", "butt", "buttle", "butz", "kuntz", "kunz", "kunze", "kuntze", "weiner",
  "weiners", "wiener", "assante", "asante", "assange", "assad", "assis", "assisi", "assouline", "dikshit",
  "dikshita", "dixit", "phuc", "bich", "fanny", "fannie", "gay", "gaye", "gaylord", "moron", "morona", "morone",
  "cumming", "cummings", "cummins", "cumberbatch", "cumbria", "cumbernauld", "cumani", "cumhur", "cuma",
  "scunthorpe", "penistone", "shitake", "shiitake", "shittu", "shital", "shitij", "shitanshu", "shitala", "shitole",
  "sexton", "sexsmith", "essex", "sussex", "middlesex", "wessex", "titus", "tito", "titan", "titmuss", "titcomb",
  "wankel", "pissarro", "pisarro", "dyke", "dykes", "vandyke", "fagan", "fagin", "fagen", "fagerlund",
  "fagerstrom", "fagerberg", "fagernes", "faggiano", "raper", "rapp", "rapaport", "arsenault", "arsenio",
  "arsenal", "analia", "analisa", "analise", "anali", "analee", "analeigh", "kikelomo", "kikuchi", "kikuyu",
  "kiki", "negron", "negri", "montenegro", "snigger",
  "bastien", "bastiaan", "bastianelli", "bastide", "jizzakh", "pornthip", "porntip",
  "pornchai", "pornpimol", "pornsak", "pornpan", "pornthep", "pornsawan", "pornphan", "pornnapa", "pornpawee",
  "pornwipa", "pornrat", "pornpha", "pornpong", "pornprom", "cockrell", "cockrum", "coxon", "haycock",
  "pocock", "kuntal", "cunha", "cunningham", "cunnington", "slutsky", "slutzky",
  "pusey", "tittle", "tittel", "titley", "titterington",
  "prickett", "pricket", "pricer", "peniel", "penistan", "peniston", "penson", "pennis", "hooker",
  "ballard", "dyck", "dykstra",
]);

/**
 * Prefixes that make a token a name even though a profane string appears at its start.
 * Japanese "fuku" (Fukuda, Fukushima, Fukuoka, ...), Thai "porn" given names, Scandinavian "fager".
 */
export const ALLOWED_PREFIXES = [
  "fuku", "fuka", "fukui", "fukase", "fukami", "fuke", "fukazawa", "fukumoto", "fukunaga", "fukuyama",
  "fager", "dikshi", "analia", "analis", "shittu", "cumm", "cumb", "cumh", "cuma", "cumi",
  "hancock", "cockburn", "sexton", "pissar", "penist", "kikel", "kikuc",
  "pornth", "pornti", "pornch", "pornpi", "pornsa", "pornpa", "pornna", "pornwi", "pornra", "pornpo", "pornpr",
];

/**
 * Terms that are abusive even when embedded in a longer token ("thefuckingking"). Other dataset terms are
 * ambiguous when embedded (dick in Dickinson, sex in Sexton) and only queue a human review.
 */
export const STRONG_TERMS = new Set([
  "fuck", "nigger", "cunt", "bitch", "whore", "bastard", "blowjob", "gangbang", "handjob", "africoon",
  "abeed", "chingchong", "motherfucker", "hitler", "nazi", "paedophile", "pedophile", "faggot",
]);

/**
 * Terms that are severe even in free text (titles, bios, comments): slurs and abusive sexual terms.
 * Ordinary swearing and words with legitimate uses (sex in biology, cock, ass, tit, dyke in geology) only ask for a review.
 */
export const HATE_TERMS = new Set([
  "nigger", "abeed", "africoon", "arabush", "boonga", "chingchong", "chink", "kike", "tranny", "spastic",
  "retard", "fag", "faggot", "cunt", "whore",
]);

/** Inflections that still count as the same word when they trail a profane term ("dicks", "shitty"). */
export const WORD_SUFFIXES = new Set([
  "s", "es", "ed", "er", "ers", "ing", "in", "y", "ty", "ie", "ies", "head", "heads", "face", "faces", "hole",
  "holes", "bag", "bags", "wad", "wads", "ass", "boy", "man", "lord", "bot",
]);
