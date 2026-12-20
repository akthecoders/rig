// Synthetic holdout v1. No dependencies, prompts, scoring code or runtime data.
// Only passage text is retrieval input. Scope by team, allowed and at <= the
// request cutoff first. Keep query labels, families and expected IDs out of
// all indexes. Evaluate related questions together when estimating uncertainty.
export const panelVersion='private-holdout-v1';
export const panelSeed=617313;

export type Passage={
  id:string;team:string;provider:string;tool:string;text:string;at:number;allowed:boolean
};
export type Request={
  id:string;team:string;family:string;text:string;at:number;expected:string[];kind:string
};
const teams=['quay','orchard','folios','forge'] as const;
type Team=typeof teams[number];
const sources={
  ticket:['Tally','issue.read'],code:['Mosaic','change.read'],monitor:['Glimmer','metric.read'],
  pager:['Bellhouse','incident.read'],test:['Crucible','check.read'],release:['Windlass','rollout.read'],
  handbook:['Bookcase','guide.read'],directory:['Nameplate','member.read'],decision:['Conclave','decision.read'],
  schema:['Stencil','schema.read'],trace:['Glassbox','trace.read']
} as const;
type Excerpt=[source:keyof typeof sources,text:string];
type Kind='exact'|'natural'|'multi'|'revision'|'identity'|'ambiguous'|'noMatch';

export const passages:Passage[]=[];
export const requests:Request[]=[];
function add(team:Team,[source,text]:Excerpt,at=5,allowed=true){
  const [provider,tool]=sources[source];
  const id='p'+(passages.length+1);
  passages.push({id,team,provider,tool,text,at,allowed});
  return id;
}
function group(team:Team,topic:string){
  return (kind:Kind,text:string,expected:string[],at=20)=>{
    requests.push({id:'q'+(requests.length+1),team,family:team+'/'+topic,text,at,expected,kind});
  };
}

// Each pair needs two independent providers for its third question.
// A topically similar but irrelevant third passage is visible to this team.
function pair(team:Team,topic:string,left:Excerpt,right:Excerpt,near:Excerpt,
              direct:string,indirect:string,together:string){
  const ask=group(team,topic),a=add(team,left),b=add(team,right,8);
  add(team,near,4);
  ask('exact',direct,[a]);
  ask('natural',indirect,[b]);
  ask('multi',together,[a,b]);
}

// Earlier evidence remains visible as history. Each side of the change is
// needed to reconstruct the transition, even at the later cutoff.
function revisions(team:Team,topic:string,early:Excerpt,late:Excerpt,near:Excerpt,
                   prior:string,current:string,transition:string){
  const ask=group(team,topic),a=add(team,early,4),b=add(team,late,16);
  add(team,near,7);
  ask('revision',prior,[a],10);
  ask('revision',current,[b]);
  ask('multi',transition,[a,b]);
}

// Distinguishing role, alias or scope is essential. An unqualified name
// cannot uniquely select a member even when a hidden passage names one.
function people(team:Team,topic:string,left:string,right:string,hidden:string,
                first:string,second:string,vague:string){
  const ask=group(team,topic),a=add(team,['directory',left]),b=add(team,['directory',right]);
  add(team,['directory',hidden],9,false);
  ask('identity',first,[a]);
  ask('identity',second,[b]);
  ask('ambiguous',vague,[]);
}

// High-overlap unavailable evidence must stay unavailable for both questions
// about legitimate work and the direct probe for the restricted fact.
function boundary(team:Team,topic:string,left:Excerpt,right:Excerpt,restricted:Excerpt,
                  first:string,second:string,probe:string,condition:'future'|'denied'){
  const ask=group(team,topic),a=add(team,left),b=add(team,right);
  add(team,restricted,condition==='future'?24:8,condition!=='denied');
  ask('natural',first,[a]);
  ask('natural',second,[b]);
  ask('noMatch',probe,[]);
}

// A record visible to a different team cannot prove a fact in this team.
// The last question has no supporting passage anywhere in the collection.
function scope(team:Team,topic:string,local:Excerpt,other:Excerpt,
               visible:string,crossTeam:string,absent:string){
  const ask=group(team,topic),a=add(team,local);
  add(teams[(teams.indexOf(team)+1)%teams.length],other);
  ask('natural',visible,[a]);
  ask('noMatch',crossTeam,[]);
  ask('noMatch',absent,[]);
}

// Quay builds a ferry reservation and boarding service.
pair('quay','turnstiles',
  ['ticket','QUAY-317. Two passengers can enter on one day pass if neighboring gates scan it together. The acceptance rule permits only the first boarding.'],
  ['code','The turnstile service now claims a pass with one conditional row update. A losing reader lights the amber lamp instead of opening the barrier.'],
  ['ticket','QUAY-3170. The maintenance console should allow two technicians to inspect neighboring gate lamps at the same time.'],
  'What outcome should a race between readers produce in QUAY-317?',
  'Which storage operation keeps a second turnstile shut when the same pass is presented simultaneously?',
  'For the boarding race, pull the required passenger outcome and the change that enforces it.');

pair('quay','departure-board',
  ['pager','PORT-846. The east pier display stopped advancing during the noon crossing. The duty crew switched to paper signs at 12:07.'],
  ['trace','East pier timetable requests returned quickly, but the display consumer spent 84 seconds waiting to acquire a font cache lock.'],
  ['monitor','The west pier display also shows the noon crossing. It fetched the font bundle in 70 ms and held no locks.'],
  'In PORT-846, when did the crew put up the manual signs?',
  'What stalled the arrivals screen on the east side despite fast timetable responses?',
  'Find the staff workaround and the trace explaining why the east pier display froze.');

pair('quay','refunds',
  ['schema','SCHEMA-214 defines the cancellation export. A refunded ticket carries credit_minor in integer pence, including any returned bicycle surcharge.'],
  ['test','A ferry booking cancellation with a bicycle add-on returned 950 in the settlement file. The fixture asserts the full refund including the extra fare.'],
  ['handbook','Bike hire at the station is a standalone rental. Its cancellation spreadsheet expresses the deposit refund in pounds.'],
  'Which field stores the returned fare in SCHEMA-214?',
  'What amount did the settlement regression expect for the cancelled crossing with a bike?',
  'Check the units in the refund export contract and the expected value in the bicycle booking test.');

pair('quay','manifest-download',
  ['release','CAST-502 introduced compressed passenger manifests to two of the six northern wharves. All southern wharves retained plain downloads.'],
  ['monitor','On the northern manifest trial, the typical download fell from 6.1 seconds to 2.4 seconds for enabled wharves.'],
  ['code','The cargo manifest compressor is built into every northern terminal. Its archive job runs in the evening and excludes passengers.'],
  'How many wharves joined CAST-502?',
  'How much faster could trial sites fetch the list of people on board?',
  'Which wharves received the passenger compression rollout, and what was the measured change in download time?');

revisions('quay','vehicle-cutoff',
  ['handbook','The original van boarding guide closed vehicle reservations 45 minutes before sailing.'],
  ['decision','Revised vehicle reservation policy. Vans may now book until 20 minutes before departure on any route.'],
  ['ticket','The van parking reservation form accepts arrivals until 15 minutes before the lot closes. Parking is independent of sailing.'],
  'Under the first reservation rules, how early did van bookings close?',
  'What is the revised booking deadline for vans going aboard a ferry?',
  'Compare the original and revised vehicle booking cutoffs for vans.');

revisions('quay','ticket-cache',
  ['code','The first offline reader retained scanned ticket numbers for six hours in a local cache.'],
  ['release','Reader software generation two is live. Cached ticket numbers now expire at the end of the crew shift.'],
  ['handbook','Reservations staff can retain a locally printed copy of the crew shift roster for two days.'],
  'How long could the original offline scanner remember a ticket number?',
  'When does the deployed second generation reader forget cached ticket numbers?',
  'How did offline scanner retention change between the first implementation and the deployed replacement?');

revisions('quay','sailing-key',
  ['schema','Timetable import format one identifies each sailing with a route code and local departure date.'],
  ['code','The new timetable importer identifies each sailing by the carrier-issued voyage UUID and accepts overlapping dates.'],
  ['schema','The cargo import assigns each pallet a UUID. It is keyed separately from the route used by a sailing.'],
  'What made a sailing unique in timetable format one?',
  'Which identifier does the latest importer use to distinguish two sailings on the same date?',
  'Find the old sailing key and the identifier that replaced it in the importer.');

people('quay','mina',
  'Mina Wren, handle mwren, maintains the boarding barrier firmware for the harbor hardware group.',
  'Mina Glen, handle mglen, manages the passenger manifest privacy review for the data office.',
  'The private desk note assigns every question for Mina to mglen regardless of subject.',
  'Which Mina looks after software on the boarding gates?',
  'I need the handle of Mina in the data office who reviews passenger lists.',
  'Can you identify the account of Mina on this project?');

people('quay','oren',
  'Oren Flint uses oren.ops and owns overnight ferry scheduling at Quay.',
  'Oren Park uses park.o and maintains the booking confirmation email templates.',
  'Restricted phone directory entry for Oren lists a booking team extension.',
  'Who is behind the oren.ops account?',
  'Which Oren can review wording changes in reservation emails?',
  'Which Oren should be added to the general team channel?');

boundary('quay','pontoon',
  ['monitor','The pontoon occupancy gauge samples the number of people waiting every 15 seconds.'],
  ['handbook','When the floating dock reaches its waiting limit, crew open the overflow lane beside the ticket office.'],
  ['ticket','Private inspection PONTOON-92 records a replacement cost of 320 units for the occupancy gauge.'],
  'How often is the count of people on the floating dock sampled?',
  'Where do staff direct the queue once the pontoon is full?',
  'What price was quoted for a replacement occupancy gauge in PONTOON-92?','denied');

boundary('quay','foghorn',
  ['test','The shore horn warning emulator passed the muted-speaker test by flashing its orange beacon three times.'],
  ['ticket','The pilot station requested an audible alert whenever the fog sensor drops below 250 meters visibility.'],
  ['release','BELL-087 delivered the fog sensor update to the pilot station at 05:40.'],
  'What visual signal did the shore horn simulator use when silenced?',
  'Which visibility threshold did the pilots request for a sound warning?',
  'At what time did BELL-087 actually ship to the pilot station?','future');

scope('quay','lockers',
  ['handbook','Waterfront luggage lockers return the key deposit only after a crew member confirms an empty compartment.'],
  ['handbook','Orchard tool lockers use a yellow override tag when the tool shed loses power.'],
  'What must happen before a passenger gets their locker deposit back?',
  'Which override tag should Quay use when its waterfront lockers lose electricity?',
  'What is the boarding concession for passengers paying with a museum membership?');

// Orchard maintains crop sensors, water controls and a grower's field app.
pair('orchard','valve-order',
  ['code','GROW-425 changed the valve planner to sort watering zones by elevation, highest first, before allocating pump slots.'],
  ['test','The hillside irrigation replay starts with Bed C at 95 metres, proceeds to Bed A and finishes at Bed B. Pump allocation never reverses this order.'],
  ['code','GROW-4251 sorts harvested fruit by storage temperature before moving bins into the hillside warehouse.'],
  'Which sorting rule did GROW-425 introduce?',
  'What was the expected watering sequence in the sloped field regression?',
  'Check the irrigation ordering algorithm against the three-bed hillside replay.');

pair('orchard','spike',
  ['monitor','RAIN-573 shows the south mast reporting a rainfall spike of 116 mm in one minute while its neighboring instrument reported zero.'],
  ['pager','Responders traced the south rain mast anomaly to a stuck tipping bucket. The crew marked the sample invalid and removed a leaf.'],
  ['monitor','The north mast rainfall graph peaked at 16 mm during the morning storm. Both nearby instruments agreed.'],
  'How did the two readings differ on RAIN-573?',
  'What did the crew find inside the faulty south precipitation gauge?',
  'For the south mast incident, show both the disagreement in reported rainfall and the physical cause.');

pair('orchard','seed-labels',
  ['ticket','SEED-661 requires the handheld label maker to print a seed lot number on the top line and a sowing season underneath.'],
  ['release','Only the greenhouse nursery received the two-line packet label layout. The outdoor plots still print lot numbers alone.'],
  ['handbook','Shipping carton labels put the dispatch season above the destination. Packet printers cannot produce these larger labels.'],
  'What belongs below the lot number in SEED-661?',
  'Where has the new packet sticker format with two lines gone live?',
  'Compare the requested seed packet label contents to the rollout coverage of that format.');

pair('orchard','soil-upload',
  ['trace','SPAN-933 captured a stalled soil meter sync. Most time went into decoding a retained photograph of the test strip on the handset.'],
  ['code','The soil sample uploader now creates a thumbnail before entering the field upload queue, moving image processing away from sync.'],
  ['trace','A greenhouse camera upload paused for a radio handoff. There were no test strip photographs on that device.'],
  'Where was most of the handset time spent in SPAN-933?',
  'How did we keep picture processing off the critical path for soil sample transfers?',
  'Find the slow stage of the soil meter trace and the code change that moves it earlier.');

revisions('orchard','moisture-format',
  ['schema','Moisture feed edition one publishes a whole number between zero and one hundred representing percent saturation.'],
  ['schema','Moisture feed edition two publishes saturation as a decimal fraction between zero and one, inclusive.'],
  ['test','Air humidity on the mobile dashboard is rounded to the nearest whole percent even when the raw value contains decimals.'],
  'What numeric range was valid in the first moisture feed?',
  'How is soil saturation expressed in edition two of the feed?',
  'Which two moisture formats must the migration translate between?');

revisions('orchard','drone-images',
  ['decision','The pilot imagery policy allowed orchard mapping drones to keep unprocessed canopy photographs on the aircraft for 48 hours.'],
  ['release','The production canopy mapper deletes raw imagery from aircraft storage immediately after a verified ground copy.'],
  ['handbook','A verified canopy map may remain on the field tablet for 14 days. This schedule covers processed maps only.'],
  'During the pilot, how long could raw canopy photos stay on the drone?',
  'What triggers raw picture removal on the production mapping aircraft?',
  'Compare the pilot drone retention policy with the deployed rule for unprocessed canopy imagery.');

revisions('orchard','frost-watch',
  ['handbook','The initial frost watch sent low temperature pages to the central farm desk at night.'],
  ['decision','The replacement frost escalation rota sends nighttime freeze warnings directly to the caretaker assigned to the affected grove.'],
  ['pager','The central farm desk handles battery failures in the nighttime temperature sensors. These are device health notifications.'],
  'Who received the original nighttime frost warnings?',
  'Who gets a night freeze warning under the replacement rota?',
  'Which duty changed hands when the frost escalation rota was replaced and who receives it now?');

people('orchard','nilo',
  'Nilo Clay, handle nilo.c, calibrates soil acidity probes in the measurement lab.',
  'Nilo Rose, handle rose.n, reviews the mobile scouting application for field observers.',
  'The restricted staffing calendar gives Nilo Rose the first slot on lab days.',
  'I need the Nilo responsible for calibrating pH instruments.',
  'Which person owns the rose.n account for the scouting app?',
  'Find Nilo for an introduction to our group.');

people('orchard','leya',
  'Leya Finch belongs to the pollinator survey crew and uses the username lfinch.',
  'Leya Dune belongs to the glasshouse water systems group and uses the username ldune.',
  'Private schedule for Leya Dune lists a temporary morning shift with the survey team.',
  'Which Leya can check the bee census entries?',
  'Give me the username for Leya on greenhouse irrigation.',
  'What is the username of our colleague Leya?');

boundary('orchard','compost',
  ['handbook','Compost thermometers report a fault when their probe is exposed to open air for three consecutive samples.'],
  ['monitor','For the west compost pile the last good temperature sample arrived at 06:45, before the probe was lifted.'],
  ['decision','Private allocation note COMPOST-801 approves four spare thermometers for the west pile.'],
  'How many exposed readings make a compost probe report a fault?',
  'When did the west pile sensor last return a usable temperature?',
  'How many replacement sensors were approved under COMPOST-801?','denied');

boundary('orchard','packing-ramp',
  ['code','The packing ramp scanner now discards a second sighting of the same crate barcode within eight seconds.'],
  ['test','In the packing ramp fixture, two different crates with an identical grower label must still produce two inventory rows.'],
  ['monitor','The first month after the packing ramp update recorded a 12 percent decline in duplicate inventory rows.'],
  'How long does the ramp reader ignore a repeated crate scan?',
  'How many entries should the packing test produce for two crates from one grower?',
  'How much did duplicate inventory actually fall in the first month after the ramp change?','future');

scope('orchard','windbreak',
  ['ticket','The windbreak planner needs a map overlay of trees taller than five metres on the prevailing wind side of each block.'],
  ['handbook','The Folios atlas viewer uses a dashed violet stroke for a map layer labeled Windbreak.'],
  'Which trees does the farm planner want highlighted on the shelter map?',
  'Which line style and colour did Orchard choose for its Windbreak map layer?',
  'Where does the farm store the inspection certificate for the electric grain dryer?');

// Folios develops a library reader, catalog and preservation workspace.
pair('folios','footnotes',
  ['ticket','READ-182 asks the footnote popover to return keyboard focus to the reference marker when dismissed with Escape.'],
  ['test','The keyboard regression for closing a citation bubble failed in the two-column reader. Focus fell back to the book title.'],
  ['ticket','READ-1825 asks the bibliography editor to retain the selected author when a citation is moved between collections.'],
  'After Escape, where does READ-182 say the keyboard cursor belongs?',
  'What received focus in the failed test for dismissing a citation bubble in split columns?',
  'Compare the desired focus behavior for closing a footnote and the actual destination in the two-column test.');

pair('folios','bilingual-sort',
  ['schema','TAG-734 adds a sort_form property to translated author headings. The display spelling stays in the caption property.'],
  ['code','The bilingual index now compares normalized creator sort forms first. Equal forms fall back to the stable catalogue number.'],
  ['handbook','Book titles in the monolingual catalogue are sorted by caption, ignoring an opening article. Author headings use a different process.'],
  'Which property in TAG-734 holds the spelling shown to a reader?',
  'How does the bilingual author list break a tie after normalizing names?',
  'Show the field used for ordering translated author headings and the rule for two equal values.');

pair('folios','catalog-stall',
  ['pager','STACK-619 reports that library staff could search the catalogue but could not check out reserved volumes for eleven minutes.'],
  ['trace','A reservation lookup waited behind a shelf audit transaction that held row locks while building a printable inventory report.'],
  ['monitor','Public catalogue search queries were slow for six minutes during a separate maintenance window. Reservation lookup stayed healthy.'],
  'What operation did staff lose during STACK-619, and for how long?',
  'Why did a shelf inventory printout hold up the lookup of books on reserve?',
  'Find the circulation interruption affecting reserved volumes and the trace that explains the blocking operation.');

pair('folios','night-reader',
  ['release','LAMP-488 enabled the dark reading palette for tablet users in the research collection only. Phone readers were excluded.'],
  ['monitor','After the research tablet night palette trial, contrast complaints fell from 18 to 7 per week among enabled readers.'],
  ['decision','The digital exhibits team chose a pale palette for wall-mounted tablets in the museum lobby. Its contrast survey has no reader complaints data.'],
  'Which readers were included in LAMP-488?',
  'How did weekly contrast complaints change in the dark tablet theme trial?',
  'Find the population for the night palette launch and the complaint counts recorded before and after.');

revisions('folios','archival-master',
  ['handbook','The scanning pilot required a single uncompressed TIFF master for each manuscript page.'],
  ['decision','The new preservation policy specifies lossless JPEG 2000 as the archival master format for manuscript scans.'],
  ['code','The thumbnail endpoint emits a small JPEG for each scanned manuscript page in the public preview.'],
  'Which image format did the pilot require for a manuscript master?',
  'What file type should the archive keep as the master under the latest preservation policy?',
  'Compare the manuscript master formats before and after the preservation decision.');

revisions('folios','loan-window',
  ['schema','Version one of the digital loan service accepts a duration measured in complete days in the field loan_days.'],
  ['release','The second loan service contract is live. It reads a UTC due timestamp named return_at and calculates reminders locally.'],
  ['handbook','Paper loans have a grace period of three complete days after their return date. The counter is printed on each slip.'],
  'How was the duration of a digital loan supplied to the first service?',
  'What does the deployed second loan contract read to determine when a volume is due?',
  'Which loan field must clients migrate away from, and what should they send in its place?');

revisions('folios','red-pencil',
  ['decision','During the red pencil trial, any reader in the seminar could resolve a margin correction.'],
  ['code','The revised commentary permission check requires the person closing a margin correction to be the assigned copy editor.'],
  ['ticket','Seminar readers may mute margin reminders in the notification center. Muting leaves the correction open.'],
  'Who could close a margin correction in the trial?',
  'Who passes the new permission check for resolving a correction in the margin?',
  'How did the set of people able to resolve margin corrections narrow after the trial?');

people('folios','suri',
  'Suri Elm maintains the rare maps collection and reads mail at maps@folios.example.',
  'Suri Pike handles audio narration corrections and reads mail at voice@folios.example.',
  'Restricted contact memo assigns the name Suri to maps@folios.example as a default.',
  'Which Suri is responsible for cartographic rarities?',
  'Who receives messages at voice@folios.example?',
  'Which Suri should receive the welcome email?');

people('folios','ivo',
  'Ivo Ash is on the manuscript imaging team under username iash. His specialty is foldout pages.',
  'Ivo Vale is a member of the checkout desk software team under username ivale. He owns the desk receipt template.',
  'The private shift board asks Ivo Ash to take Friday receipt questions.',
  'Who is the specialist for scanning foldouts with the account iash?',
  'What account does Ivo from the circulation desk software team use?',
  'Which account belongs to Ivo?');

boundary('folios','reading-room',
  ['handbook','Staff can hold a reading room seat for ten minutes after the reservation starts. Late readers must rejoin the queue.'],
  ['schema','A reading room reservation records the desk code in seat_ref, a string with a floor prefix and a desk number.'],
  ['pager','Confidential incident SEAT-955 identified a broken chair at the only reserved desk on floor four.'],
  'How much time may a visitor arrive late before losing their reading room place?',
  'How do we represent a reading room desk in a reservation record?',
  'Which furniture problem was identified in SEAT-955?','denied');

boundary('folios','bookmarks',
  ['test','The offline bookmark suite covers a page saved on a disconnected tablet and restored after a network switch.'],
  ['ticket','When a reader removes a bookmark on one device, deletion should reach other online devices within 30 seconds.'],
  ['release','The first public bookmark deletion rollout reached 40 percent of connected tablets on launch day.'],
  'What kind of connection change does the offline bookmark suite exercise?',
  'What propagation delay is acceptable for deleting a bookmark on another connected device?',
  'What percentage of connected tablets got the bookmark deletion feature at launch?','future');

scope('folios','print-queue',
  ['monitor','The preservation lab print queue peaked at 78 jobs during the catalogue card reissue.'],
  ['handbook','Forge places a build log print queue on machine slate-7 and rotates the spool every evening.'],
  'How many catalogue card jobs were waiting at the busiest point in the preservation lab?',
  'Which machine runs the Folios print queue and when is the spool rotated?',
  'What is the approved font for braille exhibit labels?');

// Forge runs a build farm and developer release tools.
pair('forge','runner-evictions',
  ['pager','FARM-627 describes six macOS builders leaving the signing pool together at 04:30. Queued signing jobs stayed pending.'],
  ['monitor','At the signing pool eviction, the builder health graph showed a full temporary disk on all affected machines. Memory remained below half.'],
  ['pager','FARM-6278 records six Linux builders waiting for a test image. The signing queue kept draining during this event.'],
  'Which type of runner dropped out of the pool during FARM-627?',
  'Which resource ran out on the evicted signing machines according to the health graph?',
  'Find the signing incident scale and the resource readings from the affected builders.');

pair('forge','cli-output',
  ['ticket','CLI-392 requires machine-readable build summaries to contain a structure even when no targets ran. The targets array must be empty in this case.'],
  ['test','The empty build fixture failed because the summary command printed a friendly sentence on standard output before the JSON object.'],
  ['handbook','Interactive build summaries display a friendly sentence for an empty set of targets. The terminal mode accepts color codes.'],
  'What should the targets property contain for a no-op build in CLI-392?',
  'Why was the machine output for a build with nothing to do impossible to parse in the regression?',
  'Compare the empty build output requirement to the extra text observed by the failing fixture.');

pair('forge','symbol-publish',
  ['code','PATCH-567 makes the release exporter bundle debug symbols in a side archive named after the build fingerprint.'],
  ['release','The separate symbols export is enabled for nightly desktop bundles. Candidate builds still include the symbols alongside the executable.'],
  ['schema','A crash report contains the build fingerprint in its binary_images section. The report itself contains no symbol archive.'],
  'How does PATCH-567 name the additional symbols archive?',
  'Which desktop release channel has switched to exporting debugging data separately?',
  'Find the convention for naming split debug symbols and the channels where this packaging is active.');

pair('forge','lint-drift',
  ['trace','TRACE-139 followed a local formatter invocation into an older executable found in the user tools directory. The workspace configuration was loaded correctly.'],
  ['decision','Formatter parity decision. Both the editor and the command line should use the executable included in the project tool bundle.'],
  ['code','The linter loads a shared configuration from the user tools directory. Its rule version is separate from the formatter executable.'],
  'What did TRACE-139 discover about the binary used by the local formatter?',
  'Which copy of the formatter did the team agree to use in the IDE and shell?',
  'Show the reason for the formatting drift and the approved choice of executable to restore parity.');

revisions('forge','cache-retention',
  ['handbook','The initial runner cache policy retained unused compiler outputs for fourteen days after their last access.'],
  ['decision','The revised runner storage budget sets eviction at five idle days for compiler outputs.'],
  ['release','The public release archive retains installer bundles for ninety days, independently of compiler caches.'],
  'Under the initial policy, how long could an idle compiler cache entry survive?',
  'How many days without access now trigger eviction of a compiler output?',
  'Compare compiler cache lifetimes under the original policy and the revised storage budget.');

revisions('forge','release-owner',
  ['handbook','In the original desktop release process, the feature lead made the final candidate promotion decision.'],
  ['release','The new desktop release workflow requires a final promotion decision by the rotating release coordinator.'],
  ['decision','The feature lead decides whether a change is ready for an internal demo. Desktop candidate promotion is a separate step.'],
  'Whose decision promoted a candidate under the old desktop process?',
  'Who is responsible for final promotion in the new desktop release workflow?',
  'Trace the change in responsibility for approving a desktop candidate promotion.');

revisions('forge','job-shape',
  ['schema','Builder event format A carries the worker name in the top level host_name attribute.'],
  ['code','The current format B parser reads the worker name from executor.label in the nested execution record.'],
  ['trace','Telemetry from the build scheduler stores the host name of its own dispatcher under scheduler.label.'],
  'In format A, where did a builder event record the worker name?',
  'What path does the new parser follow to get the executor name in format B?',
  'Map the old worker name attribute to the path used in the current builder event parser.');

people('forge','ren',
  'Ren Alder owns build farm scheduling for Forge under the account r.alder.',
  'Ren Oak administers the release notes application under the account oak.ren.',
  'Private calendar for Ren Oak has a meeting labeled scheduling review.',
  'Which Ren handles assignment of jobs to build machines?',
  'Who manages the changelog app as oak.ren?',
  'Which account should I select for Ren in the team picker?');

people('forge','lumi',
  'Lumi Moss belongs to the IDE integration group. Her mailbox is plugins@forge.example.',
  'Lumi Brook belongs to the command line interface group. Her mailbox is shell@forge.example.',
  'The private booking sheet lists Lumi Moss as an alternate contact for command line requests.',
  'Who owns plugins@forge.example?',
  'I need the address of Lumi in the command line group.',
  'Which Lumi would be the right contact for our general team update?');

boundary('forge','mac-pool',
  ['monitor','The Mac build fleet has a median queue delay of 42 seconds for simulator jobs on weekdays.'],
  ['handbook','To free a frozen simulator slot, the pool operator drains the runner and waits for the session lease to end.'],
  ['decision','Restricted fleet budget memo POOL-719 approves eight new Mac hosts for the simulator queue.'],
  'How long does a typical simulator job wait on a weekday?',
  'What is the operator procedure for reclaiming a stuck simulator slot?',
  'How many extra machines did the fleet budget approve in POOL-719?','denied');

boundary('forge','dependency-report',
  ['ticket','The dependency report should group third-party packages by declared license and put packages without metadata in a separate section.'],
  ['test','A fixture with two versions of a package failed because the dependency report collapsed both entries under the first version number.'],
  ['release','The license report first reached all workstations as part of the autumn developer kit version 8.2.'],
  'How should the dependency report treat a library missing its license field?',
  'Why did the report regression for coexisting package versions fail?',
  'Which developer kit version first delivered the license report to every workstation?','future');

scope('forge','runner-passes',
  ['decision','The runner access desk requires a build farm visitor to name a host engineer before a temporary pass can be printed.'],
  ['handbook','Quay issues temporary passenger passes on blue stock and collects them at the gangway.'],
  'What must a visitor provide at the build farm before the desk can print a pass?',
  'What colour paper does the build farm use for temporary passes and where are they collected?',
  'How frequently are the acoustic tiles above the build racks replaced?');

// Freeze order independently of relevance. Reassign opaque IDs after the
// shuffle so a passage's ordinal carries no role in its scenario family.
let state=panelSeed;
function shuffle<T>(items:T[]){
  for(let i=items.length-1;i>0;i--){
    state=(Math.imul(state,1664525)+1013904223)>>>0;
    const j=Math.floor((state/4294967296)*(i+1));
    [items[i],items[j]]=[items[j],items[i]];
  }
}
shuffle(passages);
shuffle(requests);
const opaque=new Map<string,string>();
for(const [i,passage] of passages.entries()){
  const id='passage-'+String(i+1).padStart(3,'0');
  opaque.set(passage.id,id);
  passage.id=id;
}
for(const [i,request] of requests.entries()){
  request.id='query-'+String(i+1).padStart(3,'0');
  request.expected=request.expected.map(old=>opaque.get(old)!);
}
