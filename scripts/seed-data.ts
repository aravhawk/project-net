/**
 * Development seed content. Realistic, specific, international. Nothing here ships to production:
 * `pnpm seed:dev` refuses to run against a real DATABASE_URL.
 */

export type SpaceSlug = "software-systems" | "ai-ml" | "hardware-robotics" | "science-research";
export type Provider = "github" | "orcid" | "domain";

export type SeedMember = {
  key: string;
  name: string;
  handle: string;
  email: string;
  /** "f1" and "f2" are the two administrators. */
  inviter: string;
  joinedDaysAgo: number;
  spaces: SpaceSlug[];
  verify: { provider: Provider; externalId: string; handle: string; url: string }[];
  bio: string;
  location: string;
  pronouns?: string;
  links: { label: string; url: string }[];
  follows: string[];
};

export const MEMBERS: SeedMember[] = [
  {
    key: "priya",
    name: "Priya Raman",
    handle: "priyaraman",
    email: "priya.raman@example.org",
    inviter: "f1",
    joinedDaysAgo: 34,
    spaces: ["ai-ml", "software-systems"],
    verify: [{ provider: "github", externalId: "7340112", handle: "priyaraman", url: "https://github.com/priyaraman" }],
    bio: "Inference engineer. I make language models cheaper to serve, mostly on hardware people can actually buy.",
    location: "Bengaluru, India",
    pronouns: "she/her",
    links: [{ label: "Notes", url: "https://priya.example.org/notes" }],
    follows: ["tomasz", "mateo", "karim"],
  },
  {
    key: "tomasz",
    name: "Tomasz Kowalczyk",
    handle: "tkowalczyk",
    email: "tomasz.kowalczyk@example.org",
    inviter: "f1",
    joinedDaysAgo: 33,
    spaces: ["hardware-robotics"],
    verify: [{ provider: "domain", externalId: "kowalczyk.example.org", handle: "kowalczyk.example.org", url: "https://kowalczyk.example.org" }],
    bio: "Embedded engineer building motion control for small machines. Stepper motors, encoders and too many oscilloscope screenshots.",
    location: "Kraków, Poland",
    links: [{ label: "Workshop log", url: "https://kowalczyk.example.org/log" }],
    follows: ["yuki", "priya", "lina"],
  },
  {
    key: "amara",
    name: "Amara Okafor",
    handle: "amaraokafor",
    email: "amara.okafor@example.org",
    inviter: "f1",
    joinedDaysAgo: 31,
    spaces: ["science-research", "ai-ml"],
    verify: [{ provider: "orcid", externalId: "0000-0003-4412-7710", handle: "0000-0003-4412-7710", url: "https://orcid.org/0000-0003-4412-7710" }],
    bio: "Computational biologist working on variant calling for low-coverage and non-reference genomes.",
    location: "Lagos, Nigeria",
    pronouns: "she/her",
    links: [{ label: "ORCID", url: "https://orcid.org/0000-0003-4412-7710" }],
    follows: ["ingrid", "karim", "priya"],
  },
  {
    key: "mateo",
    name: "Mateo Fernández",
    handle: "mateof",
    email: "mateo.fernandez@example.org",
    inviter: "f2",
    joinedDaysAgo: 30,
    spaces: ["software-systems"],
    verify: [{ provider: "github", externalId: "18820471", handle: "mfernandez-dev", url: "https://github.com/mfernandez-dev" }],
    bio: "Compilers and language tooling. Currently interested in parsers that survive half-typed code.",
    location: "Buenos Aires, Argentina",
    pronouns: "he/him",
    links: [{ label: "Source", url: "https://github.com/mfernandez-dev" }],
    follows: ["karim", "priya", "yuki"],
  },
  {
    key: "ingrid",
    name: "Ingrid Sørensen",
    handle: "ingridsorensen",
    email: "ingrid.sorensen@example.org",
    inviter: "f2",
    joinedDaysAgo: 29,
    spaces: ["science-research"],
    verify: [{ provider: "orcid", externalId: "0000-0001-7783-2159", handle: "0000-0001-7783-2159", url: "https://orcid.org/0000-0001-7783-2159" }],
    bio: "Polar remote sensing. I work with altimetry products and spend a lot of time on where they disagree.",
    location: "Aarhus, Denmark",
    links: [{ label: "ORCID", url: "https://orcid.org/0000-0001-7783-2159" }],
    follows: ["amara", "lina"],
  },
  {
    key: "yuki",
    name: "Yuki Tanaka",
    handle: "yukitanaka",
    email: "yuki.tanaka@example.org",
    inviter: "priya",
    joinedDaysAgo: 24,
    spaces: ["hardware-robotics", "software-systems"],
    verify: [{ provider: "github", externalId: "5560983", handle: "ytanaka", url: "https://github.com/ytanaka" }],
    bio: "Designs keyboards and input devices. Firmware in C, PCBs in KiCad, opinions about key travel.",
    location: "Kyoto, Japan",
    links: [{ label: "Builds", url: "https://yuki.example.org/builds" }],
    follows: ["tomasz", "mateo"],
  },
  {
    key: "karim",
    name: "Karim Haddad",
    handle: "karimhaddad",
    email: "karim.haddad@example.org",
    inviter: "amara",
    joinedDaysAgo: 22,
    spaces: ["software-systems"],
    verify: [{ provider: "domain", externalId: "haddad.example.org", handle: "haddad.example.org", url: "https://haddad.example.org" }],
    bio: "Distributed systems and storage. I like measuring things that other people assume.",
    location: "Beirut, Lebanon",
    pronouns: "he/him",
    links: [{ label: "Writing", url: "https://haddad.example.org/writing" }],
    follows: ["mateo", "priya", "amara"],
  },
  {
    key: "lina",
    name: "Lina Nguyen",
    handle: "linanguyen",
    email: "lina.nguyen@example.org",
    inviter: "tomasz",
    joinedDaysAgo: 19,
    spaces: ["ai-ml", "hardware-robotics", "science-research"],
    verify: [
      { provider: "github", externalId: "29917654", handle: "linanguyen", url: "https://github.com/linanguyen" },
      { provider: "orcid", externalId: "0000-0002-9054-3318", handle: "0000-0002-9054-3318", url: "https://orcid.org/0000-0002-9054-3318" },
    ],
    bio: "Computer vision for agriculture, with a camera rig built from parts I could source locally.",
    location: "Da Lat, Vietnam",
    pronouns: "she/her",
    links: [{ label: "Field notes", url: "https://lina.example.org" }],
    follows: ["tomasz", "ingrid", "priya"],
  },
];

// ------------------------------------------------------------------ content
export type SeedProject = {
  key: string;
  author: string;
  space: SpaceSlug;
  daysAgo: number;
  title: string;
  summary: string;
  status: "idea" | "building" | "shipped" | "paused" | "archived";
  tags: string[];
  links?: { label: string; url: string }[];
  body: string;
  watchers?: string[];
  updates: { daysAgo: number; title?: string; tags?: string[]; body: string }[];
  featured?: boolean;
};

export const PROJECTS: SeedProject[] = [
  {
    key: "specdec",
    author: "priya",
    space: "ai-ml",
    daysAgo: 20,
    title: "Draft-model tuning for speculative decoding on one consumer GPU",
    summary: "Finding the smallest draft model that still pays for itself when serving a 7B target on a single 12 GB card.",
    status: "building",
    tags: ["llm-inference", "speculative-decoding", "cuda"],
    links: [{ label: "Original paper", url: "https://arxiv.org/abs/2211.17192" }],
    featured: true,
    watchers: ["tomasz", "mateo", "karim", "lina"],
    body: `Speculative decoding hides the latency of a large model by letting a small draft model propose several tokens that the target verifies in one forward pass. The papers mostly report results on datacenter GPUs. I want to know where it stops paying off on a 12 GB consumer card, where memory pressure matters as much as FLOPs.

## Setup

- Target: a 7B instruction-tuned model in 4-bit weights, about 4.5 GB resident.
- Draft candidates: 68M, 160M and 410M parameter models, all fine-tuned on the target's own outputs.
- Workload: 2,000 prompts from three tasks (code completion, summarization, open chat), batch size 1, greedy and temperature 0.7.
- Metric: wall-clock tokens per second, plus the acceptance rate per position.

## What I am measuring

The useful quantity is not draft speed but the expected number of accepted tokens per target pass. With acceptance probability \`a\` per position and a draft length \`k\`, the expected tokens per pass is roughly \`(1 - a^(k+1)) / (1 - a)\`. A draft that is twice as fast but agrees ten percent less can easily lose.

I will keep the harness and raw per-prompt logs in this project so the numbers can be checked.`,
    updates: [
      {
        daysAgo: 14,
        title: "Acceptance falls off quickly above temperature 0.8",
        tags: ["llm-inference", "benchmarks"],
        body: `First full run with the 160M draft and draft length 4.

| Task | Temperature | Acceptance (position 1) | Tokens/s | Speedup |
|---|---|---|---|---|
| Code completion | 0 | 0.81 | 61.4 | 1.9x |
| Summarization | 0 | 0.74 | 55.0 | 1.7x |
| Open chat | 0 | 0.66 | 47.2 | 1.4x |
| Open chat | 0.7 | 0.52 | 36.1 | 1.1x |

Code is the easy case because the draft learns the target's habits for boilerplate. Open chat at temperature 0.7 is barely above break-even once the draft's own memory traffic is counted. I suspect the 410M draft will do better on acceptance but lose on the extra weights it keeps resident.

Next: sweep draft length per task instead of fixing it at 4.`,
      },
      {
        daysAgo: 6,
        title: "Per-task draft length recovers most of the loss",
        tags: ["llm-inference", "speculative-decoding"],
        body: `Choosing the draft length per request, from the running acceptance rate of the last 16 steps, helps more than I expected.

\`\`\`python
def next_k(history, k_min=1, k_max=7):
    # history: list of accepted-token counts from recent target passes
    if not history:
        return 4
    recent = history[-16:]
    mean_accepted = sum(recent) / len(recent)
    # draft one more than we usually get, never more than k_max
    return max(k_min, min(k_max, round(mean_accepted) + 1))
\`\`\`

Open chat at temperature 0.7 goes from 1.1x to 1.3x. Code completion rises from 1.9x to 2.2x because it can run longer drafts safely. The adaptive rule costs nothing measurable.

The 410M draft is still behind the 160M in tokens per second, even with higher acceptance, because the extra 0.8 GB of weights pushes the KV cache into a smaller batch of contexts. Writing that up with the memory numbers.`,
      },
    ],
  },
  {
    key: "stepper",
    author: "tomasz",
    space: "hardware-robotics",
    daysAgo: 19,
    title: "Closed-loop stepper driver with a magnetic encoder",
    summary: "A small driver board that uses a 12-bit magnetic encoder to correct missed steps on a NEMA 17 without giving up smooth low-speed motion.",
    status: "building",
    tags: ["stepper", "motion-control", "pcb"],
    links: [{ label: "Klipper documentation", url: "https://www.klipper3d.org/" }],
    featured: true,
    watchers: ["yuki", "lina"],
    body: `Open-loop steppers are wonderful until they lose steps and nobody notices. I am building a driver board around an off-the-shelf stepper driver IC with a 12-bit magnetic encoder on the motor shaft, so the controller can detect and correct a missed step before the error accumulates.

## Goals

1. Detect any position error larger than one full step within 2 ms.
2. Keep microstepping smooth below 60 RPM, where servo-style loops usually get noisy.
3. Stay under 10 euros in parts per axis.

## Architecture

The control loop runs at 10 kHz on a Cortex-M4. The outer loop is position, a cascaded inner loop shapes phase current. Encoder readout is over SPI at 8 MHz, which leaves enough room in the 100 microsecond budget for the loop and a small amount of feedforward.

The first board revision is on the bench, driving a 0.4 N·m motor with a 24 V supply. Schematics and firmware will go into the project as files as soon as the second revision fixes the ground return I got wrong.`,
    updates: [
      {
        daysAgo: 12,
        title: "First tuning pass with the cascaded loop",
        tags: ["stepper", "tuning"],
        body: `Tuned the position loop with a plain PID and the current loop with proportional-only plus a back-EMF feedforward term.

- Step response at 120 RPM target: 8% overshoot, settles in 14 ms.
- Following error at constant velocity: under 0.2 degrees.
- Idle holding noise: about 0.05 degrees peak to peak, which I will take for a first version.

The current loop is the part that cost me two evenings. The default compensation assumed a lower inductance than this motor has, so the phase current lagged and torque ripple showed up as audible noise at low speed. Measuring the actual winding inductance with an LCR meter and updating the model fixed it.`,
      },
      {
        daysAgo: 4,
        title: "Chasing a resonance near 220 RPM",
        tags: ["stepper", "resonance"],
        body: `There is a clear shudder around 220 RPM that the encoder trace shows as a position oscillation of roughly 1.8 degrees, one full step on this motor. It appears with load and not on the bench with the shaft free.

Things I ruled out: supply sag (the rail holds within 80 mV), encoder noise (I logged raw readings with the motor driven but disconnected from the loop), and SPI timing jitter.

What did work was adding a small amount of velocity damping from the encoder derivative, filtered at 800 Hz. The oscillation drops by about 10 times. I do not love adding a tuning knob for a mechanical problem, so the next experiment is a rubber isolator between the motor and the frame to see how much of this is structural.`,
      },
    ],
  },
  {
    key: "parser",
    author: "mateo",
    space: "software-systems",
    daysAgo: 17,
    title: "An incremental parser that keeps working on half-typed code",
    summary: "Experiments with error recovery in an LR parser so editors still get a usable syntax tree while the user is in the middle of typing.",
    status: "building",
    tags: ["parsing", "rust", "compilers"],
    links: [{ label: "LALRPOP", url: "https://github.com/lalrpop/lalrpop" }],
    watchers: ["karim", "yuki"],
    body: `Most parsers are written for finished programs. Editors need the opposite: a tree that is mostly right while a line is half written, an argument list is unclosed, or a brace is missing three screens down.

I am building a small parser generator in Rust that emits LR tables with explicit recovery states. The goal is that a syntax error costs the editor a few nodes, not the rest of the file.

## Constraints

- Reparse after an edit in time proportional to the edit and the tree around it, not the file.
- Never panic and never loop, whatever the input.
- Keep the generated tables small enough to embed in a language server binary.

## Current approach

Recovery works by synchronizing on matching delimiters. When the parser reaches an error state it pops states until it finds one that can shift a closing token that is still open on a separate bracket stack, inserts a zero-width error node for the skipped region, and continues. The bracket stack is maintained by the lexer, so mismatches are detected independent of the grammar.

I am measuring quality with a corpus of real commit histories: take each intermediate saved state of a file and compare the recovered tree to the next valid one.`,
    updates: [
      {
        daysAgo: 8,
        title: "Synchronizing on closing delimiters",
        tags: ["parsing", "error-recovery"],
        body: `Delimiter synchronization is working on the toy expression grammar and a Rust-like subset.

On 40,000 intermediate states from 600 real commits, the recovered tree keeps the correct structure for sibling declarations after the error in 91% of cases. The failures cluster in two patterns: an unclosed string literal (the lexer swallows everything to end of line) and a missing comma in a long literal list.

\`\`\`rust
fn recover(&mut self, stack: &mut Vec<State>, brackets: &BracketStack) -> Recovery {
    while let Some(state) = stack.last() {
        if let Some(close) = brackets.innermost_open() {
            if self.tables.can_shift(*state, close) {
                return Recovery::InsertError { skipped_until: close };
            }
        }
        stack.pop();
    }
    Recovery::Abandon
}
\`\`\`

Next: have the lexer end an unclosed string at the first newline and report it as a recoverable token.`,
      },
    ],
  },
  {
    key: "leaf",
    author: "lina",
    space: "ai-ml",
    daysAgo: 9,
    title: "Leaf-spot classifier trained on phone photos from coffee farms",
    summary: "A small on-device model that recognizes the common leaf diseases on coffee plants from photos taken in field conditions.",
    status: "shipped",
    tags: ["computer-vision", "agriculture", "edge-ml"],
    watchers: ["tomasz", "ingrid"],
    body: `Public plant disease datasets are mostly photographed on a plain background under even light. Farmers photograph leaves in sun and shade, wet, with a thumb in frame. Models trained on the clean data fall apart on those photos.

So I collected 9,400 photos across 14 farms in the Central Highlands with a budget phone and labelled them with an agronomist. Five classes: healthy, leaf rust, brown eye spot, cercospora, and other damage.

## Model

A MobileNetV3-small backbone with a 5-way head, fine-tuned with strong color and blur augmentation, quantized to int8. It is 2.6 MB and runs at about 40 ms per image on a four-year-old phone.

## Result

Macro F1 of 0.87 on photos from farms the model never saw, compared with 0.58 for the same architecture trained only on the public dataset. The most common confusion is early leaf rust against other damage, which an agronomist also hesitates over.

The app and the labelled photo set are shared with the cooperatives that helped collect them.`,
    updates: [
      {
        daysAgo: 3,
        title: "Shipped to two cooperatives",
        tags: ["edge-ml", "deployment"],
        body: `The app is now in use by two cooperatives, about 60 farmers. What I learned from the first week:

- Nobody uses the confidence number. They want to know "should I worry or call someone". I replaced it with three states and a plain sentence for each.
- Photos taken at midday under harsh light lose the most accuracy. A one-line prompt to step into shade before taking the photo helps more than any change to the model.
- Offline mode matters more than I assumed. Several farms have no signal at all, so results are stored and synced when the phone is next in town.

Next I am collecting corrections: when a farmer or agronomist disagrees with a result, that photo goes into the next training round.`,
      },
    ],
  },
];

export type SeedResearch = {
  author: string;
  space: SpaceSlug;
  daysAgo: number;
  title: string;
  summary: string;
  tags: string[];
  links?: { label: string; url: string }[];
  body: string;
};

export const RESEARCH: SeedResearch[] = [
  {
    author: "amara",
    space: "science-research",
    daysAgo: 16,
    title: "Variant calling differences at 4x coverage: GATK HaplotypeCaller against DeepVariant",
    summary:
      "We compare SNP and indel calls from two widely used callers on 38 West African genomes sequenced at about 4x depth. Callers agree on 93% of SNPs but diverge sharply on indels in low-complexity regions, and the disagreement is not random across ancestry groups.",
    tags: ["genomics", "variant-calling", "benchmarks"],
    links: [
      { label: "GATK", url: "https://gatk.broadinstitute.org/" },
      { label: "DeepVariant", url: "https://github.com/google/deepvariant" },
    ],
    body: `## Question

Reference panels and most caller training data come from deeply sequenced individuals of mostly European ancestry. Low-pass sequencing is attractive for large cohorts in places where deep sequencing is unaffordable. We asked how much the choice of caller changes the resulting variant set when depth is around 4x.

## Method

38 individuals from three populations, sequenced to 3.6x to 4.4x. Reads aligned to GRCh38 with identical settings. We ran HaplotypeCaller (4.5, default filtering) and DeepVariant (1.6, WGS model), then compared concordance against a truth set built from the 11 individuals who also have 30x data.

## Findings

- SNP concordance between callers is 93% and both are within 2 points of each other on precision against the truth set.
- Indel recall differs by 14 points in regions flagged as low complexity. DeepVariant recovers more but with a higher false positive rate in homopolymer runs.
- Errors are not evenly distributed: the one population with the most distance from the reference has about 1.5 times the discordant calls per megabase.

## Limits

The truth set comes from the same 11 individuals, so it cannot tell us about variants absent from them. We did not tune either caller. The sample is small, and we treat the ancestry result as a hypothesis for a larger cohort.`,
  },
  {
    author: "ingrid",
    space: "science-research",
    daysAgo: 13,
    title: "Seasonal bias in a gridded sea-ice thickness product near the Fram Strait",
    summary:
      "Comparing satellite altimetry thickness with upward-looking sonar moorings, we find the product is biased thick by 0.3 to 0.5 m in late winter, consistent with snow depth being assumed from a climatology that is too deep for the region.",
    tags: ["sea-ice", "remote-sensing", "altimetry"],
    links: [{ label: "CryoSat mission", url: "https://earth.esa.int/eogateway/missions/cryosat" }],
    body: `## Context

Altimetry gives sea-ice freeboard, the height of ice above the water. Converting freeboard to thickness needs the snow depth and snow density on top, and these are usually taken from a climatology rather than measured.

## Approach

We compare a widely used monthly 25 km thickness product with upward-looking sonar moorings in the Fram Strait over seven winters. The sonar measures draft directly, which converts to thickness with a small, well-constrained uncertainty.

The thickness relation is, for ice density $\\rho_i$, water density $\\rho_w$ and snow density $\\rho_s$:

$$h_i = \\frac{\\rho_w}{\\rho_w - \\rho_i} f + \\frac{\\rho_s}{\\rho_w - \\rho_i} h_s$$

where $f$ is freeboard and $h_s$ is snow depth.

## Result

The product is thicker than the moorings by 0.3 to 0.5 m between February and April, and the bias nearly vanishes in November. If the climatological snow depth is too large by 8 to 12 cm, the second term of the relation alone explains most of the late-winter excess.

## Next

We are repeating the comparison with a reanalysis-based snow product and with the two moorings that have co-located snow measurements. Code and the mooring extracts will be added to this entry.`,
  },
  {
    author: "karim",
    space: "software-systems",
    daysAgo: 10,
    title: "Hedged requests and tail latency amplification in a 40-way fan-out",
    summary:
      "Measurements from a production-like RPC fan-out show that hedging after the single-request p95 cuts end-to-end p99 by 31% for a 4% increase in load, while a fixed 10 ms hedge delay can double load under a slow backend.",
    tags: ["latency", "rpc", "distributed-systems"],
    links: [{ label: "The Tail at Scale", url: "https://research.google/pubs/the-tail-at-scale/" }],
    body: `## Setup

A request fans out to 40 shards and finishes when all respond. If each shard has a 1% chance of a slow response, the chance that at least one of 40 is slow is about 33%, so the median user sees the tail. This is the amplification described in the literature and the reason hedging exists.

## What we tried

Three policies on a 40-node test cluster replaying a captured traffic trace:

1. No hedging.
2. Hedge to a second replica after a fixed 10 ms.
3. Hedge after the p95 of the single-request latency, re-estimated every 30 seconds per shard.

## Results

| Policy | End-to-end p99 | Extra load |
|---|---|---|
| None | 212 ms | 0% |
| Fixed 10 ms | 168 ms | 11% |
| Adaptive p95 | 146 ms | 4% |

During a deliberately slowed backend (one shard at 5x latency) the fixed policy hedged almost every request to that shard and total load rose by 96%. The adaptive policy raised its own delay as the shard slowed and stayed at 9% extra load.

## Takeaway

The hedge delay should follow the observed distribution, not a constant. A cancel signal on the slower request matters nearly as much as the hedge itself: without it, extra load roughly doubled in our runs.`,
  },
];

export type SeedAsk = { author: string; space: SpaceSlug; daysAgo: number; title: string; tags: string[]; body: string };

export const ASKS: SeedAsk[] = [
  {
    author: "yuki",
    space: "hardware-robotics",
    daysAgo: 11,
    title: "How are you calibrating per-key drift on Hall-effect keyswitches?",
    tags: ["hall-effect", "keyboards", "firmware"],
    body: `I am building a keyboard with analog Hall-effect switches and a 12-bit ADC per key. After a few weeks of use, the resting reading of individual keys drifts by 20 to 40 counts, enough to change the actuation point by a visible fraction of a millimetre.

Right now I recalibrate the resting value at boot and whenever a key has been idle for 30 seconds, but this occasionally misfires: a key held half pressed gets calibrated as its new zero.

What are people doing?

- Tracking a slow minimum with a long time constant?
- Per-key temperature compensation, or is that overkill?
- Anything that works without a dedicated reference magnet?

Happy to share the firmware and the logged ADC traces if that helps anyone reproduce it.`,
  },
  {
    author: "lina",
    space: "ai-ml",
    daysAgo: 7,
    title: "Handling label noise when agronomists disagree on early-stage disease photos",
    tags: ["label-noise", "computer-vision", "datasets"],
    body: `In my coffee-leaf dataset, two agronomists labelling the same photo agree on about 82% of the early-stage disease cases. Healthy and advanced disease are near 98%. The disagreement is real: some of these are ambiguous even in person.

Training on a single annotator's labels bakes their habits into the model. Majority vote needs three annotators per photo, which I cannot afford for all 9,000 images.

Options I am weighing:

1. Collect a second label only for photos where the first model is uncertain, then train with soft labels from the pair.
2. Keep one label per photo but add a noise-robust loss.
3. Model the annotators explicitly, with a confusion matrix per person.

Has anyone compared these on a dataset this small? I would especially like to know if option 3 is worth the complexity with only two annotators.`,
  },
];

export type SeedNote = { author: string; space: SpaceSlug; daysAgo: number; tags: string[]; body: string };

export const NOTES: SeedNote[] = [
  {
    author: "priya",
    space: "ai-ml",
    daysAgo: 5,
    tags: ["llm-inference"],
    body: "With speculative decoding the win depends more on draft and target agreement than on draft speed. A draft that is twice as fast but agrees ten percent less is a net loss on my setup.",
  },
  {
    author: "tomasz",
    space: "hardware-robotics",
    daysAgo: 8,
    tags: ["encoders", "stepper"],
    body: "Measure encoder noise with the motor running, not at rest. The 12-bit readout looked clean on the bench and lost about three bits once the phase currents were switching nearby.",
  },
  {
    author: "karim",
    space: "software-systems",
    daysAgo: 2,
    tags: ["latency"],
    body: "Hedged requests cut p99 but raise load. The delay that worked for us was the p95 of single-request latency, tracked per shard, not a fixed number of milliseconds.",
  },
  {
    author: "amara",
    space: "science-research",
    daysAgo: 1,
    tags: ["bioinformatics"],
    body: "Compress a VCF with bgzip and index it with tabix, and region queries become instant. I spent two years grepping 40 GB files before someone showed me.",
  },
];

export type SeedComment = {
  /** Index into the entries created in order: see seed-dev.ts for the keys. */
  on: string;
  author: string;
  daysAgo: number;
  hour?: number;
  body: string;
  /** Key of another SeedComment (by `id`) this replies to. */
  id?: string;
  replyTo?: string;
};

export const COMMENTS: SeedComment[] = [
  {
    on: "project:specdec",
    id: "c1",
    author: "mateo",
    daysAgo: 13,
    body: "Are you counting the draft model's KV cache in the memory budget? On my last 12 GB card that was what made the larger draft lose, not the weights.",
  },
  {
    on: "project:specdec",
    id: "c2",
    replyTo: "c1",
    author: "priya",
    daysAgo: 13,
    hour: 15,
    body: "Yes, both caches are counted, and it is the bigger share than I expected. I will put the breakdown in the next update. Thanks for pushing on that.",
  },
  {
    on: "update:specdec:0",
    author: "karim",
    daysAgo: 13,
    body: "The open chat row is the interesting one. Did you try adapting the draft length per request instead of fixing it at 4? A short draft when acceptance is low should recover most of the loss.",
  },
  {
    on: "project:stepper",
    author: "yuki",
    daysAgo: 17,
    body: "What are you using for the encoder, and how is it mounted? I have had good results with a diametrically magnetized magnet in a printed holder, but runout was the thing I fought.",
  },
  {
    on: "update:stepper:1",
    author: "lina",
    daysAgo: 3,
    body: "Rubber isolators changed a similar shudder on my camera gimbal more than any filter did. Worth trying before adding another term to the loop.",
  },
  {
    on: "research:0",
    author: "ingrid",
    daysAgo: 15,
    body: "Interesting that the discordance tracks distance from the reference. Did you check whether the extra indel errors sit in regions with known reference gaps for that population?",
  },
  {
    on: "research:2",
    author: "mateo",
    daysAgo: 9,
    body: "The cancel signal result matches what I have seen. Do you cancel at the client or does the server stop work when it sees the duplicate?",
  },
  {
    on: "ask:0",
    author: "tomasz",
    daysAgo: 10,
    body: "One thing that worked for me on analog sensors: only update the zero estimate when the reading has been inside a narrow band for several seconds and is also below the running median. A half-pressed key fails the second test.",
  },
  {
    on: "ask:1",
    author: "amara",
    daysAgo: 6,
    body: "We went with option 1 on a pathology dataset. A second label for the uncertain 20% got us most of the benefit. Soft labels from the pair were better than picking either one.",
  },
  {
    on: "note:2",
    author: "priya",
    daysAgo: 1,
    body: "This matches what I see with speculative decoding too: the adaptive threshold beats a fixed one. @karimhaddad do you keep the estimate per shard or per request class?",
  },
];

/** Which members signal which entries. Keys as in COMMENTS.on, plus authors by key. */
export const SIGNALS: Record<string, string[]> = {
  "project:specdec": ["tomasz", "mateo", "karim", "lina", "amara"],
  "project:stepper": ["yuki", "lina", "priya"],
  "project:parser": ["karim", "yuki", "priya"],
  "project:leaf": ["tomasz", "ingrid", "amara", "priya", "mateo"],
  "research:0": ["ingrid", "karim", "priya"],
  "research:1": ["amara", "lina"],
  "research:2": ["mateo", "priya", "yuki", "amara"],
  "ask:0": ["tomasz", "mateo"],
  "ask:1": ["amara", "priya"],
  "note:0": ["mateo", "karim"],
  "note:1": ["yuki", "lina"],
  "note:2": ["priya", "mateo", "amara"],
  "note:3": ["ingrid", "priya"],
};
