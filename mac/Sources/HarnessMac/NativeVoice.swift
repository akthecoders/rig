import AVFoundation
import Darwin
import SwiftUI

// All trial timestamps share Core Audio's monotonic host-time domain.
private func voiceHostSeconds() -> Double {
    AVAudioTime.seconds(forHostTime: mach_absolute_time())
}

@MainActor @Observable
final class VoiceTrialTimings {
    enum Metric: String, CaseIterable {
        case reply = "Last input activity to reply signal on playback clock"
        case stop = "First voiced frame in accepted interruption to player stop return"
        case action = "Last input activity to matching visible target"
    }

    private(set) var enabled = false
    private var times: [Metric: [Double]] = [:]
    private var inputEnd: Double?
    private var awaitingPlayback = false

    func reset(enabled: Bool = false) {
        self.enabled = enabled
        times.removeAll()
        clearTurn()
    }
    func clearTurn() {
        inputEnd = nil
        awaitingPlayback = false
    }
    func captured(end: Double?) {
        guard enabled else { return }
        inputEnd = end
        awaitingPlayback = true
    }
    func playbackObserved(at time: Double) {
        guard enabled, awaitingPlayback else { return }
        awaitingPlayback = false
        record(.reply, from: inputEnd, to: time)
    }
    func verifiedDisplay() {
        guard enabled else { return }
        record(.action, from: inputEnd, to: voiceHostSeconds())
    }
    func stopped(onset: Double?, at time: Double) {
        record(.stop, from: onset, to: time)
    }
    private func record(_ metric: Metric, from start: Double?, to end: Double) {
        guard enabled, let start, start.isFinite, end.isFinite, end >= start else { return }
        times[metric, default: []].append((end-start)*1000)
    }
    func summary(_ metric: Metric) -> String {
        let sorted = (times[metric] ?? []).sorted()
        guard !sorted.isEmpty else { return "\(metric.rawValue) · No samples" }
        func percentile(_ fraction: Double) -> Int {
            Int(sorted[Int(ceil(fraction * Double(sorted.count)))-1].rounded())
        }
        return "\(metric.rawValue) · n=\(sorted.count), p50 \(percentile(0.5)) ms, p95 \(percentile(0.95)) ms"
    }
}

struct VoicePauseProgress: Equatable, Sendable {
    let rate:Double
    let frames:Int
    let lastActivity:Int
    let confirmedVoice:Bool
    var quietSeconds:Double { Double(frames-lastActivity)/rate }
    var endpoint:Bool { confirmedVoice && quietSeconds >= 0.80 }
    var earlyMarker:Int? {
        confirmedVoice && quietSeconds >= 0.28 && !endpoint && Double(frames) <= rate*10 ? lastActivity : nil
    }
    func canReuse(_ marker:Int) -> Bool { endpoint && lastActivity == marker }
}

// The tap keeps channel zero in a bounded buffer. A local preview only
// snapshots a voiced prefix. Conversion stays off the input callback.
final class VoiceSamples: @unchecked Sendable {
    private let lock = NSLock()
    private var samples: [Float] = []
    private let limit: Int
    private let detectPause: Bool
    private var voicedFrames = 0
    private var lastVoice = 0
    private var confirmedOnset = false
    private let pauseSeconds: Double
    let usesEarlyTranscription:Bool
    private let activityWindow:Int
    private var activityCount = 0
    private var activityEnergy:Float = 0
    private var activitySum:Float = 0
    private var ambientPower:Float = 0.000001
    private var lastActivity = 0
    private var sealed = false
    let rate: Double
    private let measureTiming: Bool
    private var inputEnd: Double?
    var lastTimedActivity: Double? { lock.withLock { inputEnd } }
    init(rate:Double, detectPause:Bool = false, pauseSeconds:Double = 1.15, earlyTranscription:Bool = false, measureTiming:Bool = false) throws {
        guard rate.isFinite, (8000...192000).contains(rate) else { throw VoiceIssue.input }
        self.rate = rate
        self.measureTiming = measureTiming
        self.detectPause = detectPause
        self.pauseSeconds = pauseSeconds
        usesEarlyTranscription = detectPause && earlyTranscription
        activityWindow = Int(rate*0.01)
        limit = Int(rate * 29)
        samples.reserveCapacity(limit)
    }
    func add(_ buffer: AVAudioPCMBuffer, at time: AVAudioTime? = nil) {
        guard buffer.format.sampleRate == rate, let channel = buffer.floatChannelData?[0] else { return }
        lock.withLock {
            guard !sealed else { return }
            let count = min(Int(buffer.frameLength),limit-samples.count)
            let previousActivity = lastActivity
            if detectPause && count > 0 {
                var energy: Float = 0
                for index in stride(from:0,to:count,by:4) {
                    let value = channel[index * buffer.stride]
                    energy += value * value
                }
                if energy / Float((count+3)/4) >= 0.0002 {
                    voicedFrames += count
                    lastVoice = samples.count + count
                    lastActivity = lastVoice
                }
                if usesEarlyTranscription {
                    for index in 0..<count {
                        let value = channel[index*buffer.stride]
                        activityCount += 1
                        activityEnergy += value*value
                        activitySum += value
                        if activityCount < activityWindow { continue }
                        let size = Float(activityCount)
                        let mean = activitySum/size
                        let power = max(0,activityEnergy/size-mean*mean)
                        if power >= max(0.000004,ambientPower*2.5) {
                            lastActivity = max(lastActivity,samples.count+index+1)
                        }
                        if power < 0.000025 { ambientPower = ambientPower*0.94+power*0.06 }
                        activityCount = 0
                        activityEnergy = 0
                        activitySum = 0
                    }
                }
            }
            if measureTiming, lastActivity > previousActivity {
                inputEnd = time.flatMap { $0.isHostTimeValid
                    ? AVAudioTime.seconds(forHostTime: $0.hostTime) + Double(lastActivity-samples.count)/rate : nil }
            }
            if buffer.stride == 1 {
                samples.append(contentsOf:UnsafeBufferPointer(start:channel,count:count))
            } else {
                for index in 0..<count { samples.append(channel[index*buffer.stride]) }
            }
        }
    }
    func prime(_ prefix:[Float], confirmed:Bool){
        lock.withLock {
            guard samples.isEmpty else { return }
            samples.append(contentsOf:prefix.suffix(Int(rate * 0.40)))
            lastVoice = samples.count
            lastActivity = samples.count
            confirmedOnset = confirmed
        }
    }
    var pauseDetected: Bool {
        lock.withLock {
            if usesEarlyTranscription { return progress().endpoint }
            return speechConfirmed && samples.count-lastVoice >= Int(rate*pauseSeconds)
        }
    }
    private var speechConfirmed:Bool { confirmedOnset || voicedFrames >= Int(rate*0.22) }
    var heardSpeech: Bool { lock.withLock { speechConfirmed } }
    private func progress() -> VoicePauseProgress {
        // Treat a partial activity window as evidence too. A new quiet word
        // may have started just before the final endpoint was checked.
        let size = Float(max(1,activityCount)), mean = activitySum/size
        let currentPower = max(0,activityEnergy/size-mean*mean)
        let active = activityCount>1 && currentPower >= max(0.000004,ambientPower*2.5)
        return VoicePauseProgress(rate:rate,frames:samples.count,lastActivity:active ? samples.count:lastActivity,
                                  confirmedVoice:speechConfirmed)
    }
    var transcriptionProgress:VoicePauseProgress? {
        lock.withLock { usesEarlyTranscription ? progress():nil }
    }
    func earlyAudio(excluding rejectedMarker:Int? = nil) -> (marker:Int,input:Input)? {
        lock.withLock {
            guard usesEarlyTranscription,!sealed,let marker = progress().earlyMarker,marker != rejectedMarker else { return nil }
            return (marker,Input(rate:rate,samples:samples))
        }
    }
    func sealAtEndpoint() -> VoicePauseProgress? {
        lock.withLock {
            guard usesEarlyTranscription,!sealed else { return nil }
            let current = progress()
            guard current.endpoint else { return nil }
            sealed = true
            return current
        }
    }
    func wav() throws -> Data {
        try audio().wav()
    }
    func audio() -> Input { lock.withLock { Input(rate:rate,samples:samples) } }
    struct Input: Sendable {
        let rate:Double
        let samples:[Float]
        func wav() throws -> Data { try VoiceSamples.wav(rate:rate,source:samples) }
    }
    private static func wav(rate:Double,source:[Float]) throws -> Data {
        guard source.count >= Int(rate/5),
              let format = AVAudioFormat(standardFormatWithSampleRate:rate,channels:1),
              let input = AVAudioPCMBuffer(pcmFormat:format,frameCapacity:AVAudioFrameCount(source.count)),
              let out = AVAudioFormat(commonFormat:.pcmFormatInt16,sampleRate:16000,channels:1,interleaved:false),
              let converter = AVAudioConverter(from:format,to:out),
              let output = AVAudioPCMBuffer(pcmFormat:out,frameCapacity:AVAudioFrameCount(min(464000,ceil(Double(source.count)*16000/rate))))
            else { throw VoiceIssue.input }
        input.frameLength = input.frameCapacity
        source.withUnsafeBufferPointer { input.floatChannelData![0].update(from:$0.baseAddress!,count:source.count) }
        var error:NSError?
        let provider = OneBuffer(input)
        let status = converter.convert(to:output,error:&error) { _,status in provider.take(status) }
        guard status != .error,error == nil, let pcm = output.int16ChannelData?[0],
              output.frameLength >= 3200 else { throw VoiceIssue.input }
        let length = output.frameLength * 2
        var data = Data()
        func tag(_ value:String){ data.append(contentsOf:value.utf8) }
        func number<T:FixedWidthInteger>(_ value:T) {
            withUnsafeBytes(of:value.littleEndian){data.append(contentsOf:$0)}
        }
        tag("RIFF");number(36+length);tag("WAVEfmt ");number(UInt32(16))
        number(UInt16(1));number(UInt16(1));number(UInt32(16000));number(UInt32(32000))
        number(UInt16(2));number(UInt16(16));tag("data");number(length)
        data.append(Data(bytes:pcm,count:Int(length)))
        return data
    }

    private final class OneBuffer: @unchecked Sendable {
        let lock = NSLock()
        var value:AVAudioPCMBuffer?
        init(_ buffer:AVAudioPCMBuffer){value=buffer}
        func take(_ status:UnsafeMutablePointer<AVAudioConverterInputStatus>)->AVAudioBuffer? {
            lock.withLock {
                defer {value=nil}
                status.pointee = value == nil ? .endOfStream : .haveData
                return value
            }
        }
    }
}

// An interruption needs sustained, articulated voicing in the echo-cancelled
// input. Power alone cannot interrupt a reply.
struct ReplySpeechGate {
    static let rate = 8_000
    static let frameSize = 256
    private struct Voicing { let rms:Float; let period:Int }
    private var history:[Voicing?] = []
    private var noisePower:Float = 0.000018

    var firstVoicedOffset: Int? { history.firstIndex { $0 != nil }.map { $0-history.count+1 } }

    var hasCandidate: Bool { history.suffix(3).compactMap { $0 }.count >= 2 }

    mutating func observe(_ frame:[Float], playbackEcho:Bool = false) -> Bool {
        guard frame.count == Self.frameSize else { return false }
        let voicing = playbackEcho ? nil : features(frame)
        history.append(voicing)
        if history.count > 7 { history.removeFirst() }
        let voiced = history.compactMap { $0 }
        guard voiced.count >= 5, voicing != nil,
              let low = voiced.map(\.rms).min(), let high = voiced.map(\.rms).max(),
              let short = voiced.map(\.period).min(), let long = voiced.map(\.period).max() else { return false }
        return high >= 1.28 * low || Double(long) >= 1.09 * Double(short)
    }

    private mutating func features(_ frame:[Float]) -> Voicing? {
        let mean = frame.reduce(0,+) / Float(Self.frameSize)
        let centered = frame.map { $0 - mean }
        let power = centered.reduce(0) { $0 + $1 * $1 } / Float(Self.frameSize)
        guard power.isFinite, power >= max(0.000048, noisePower * 3.5) else {
            if power.isFinite { noisePower = noisePower * 0.90 + min(power,0.000028) * 0.10 }
            return nil
        }
        let rms = sqrt(power), peak = centered.reduce(0) { max($0,abs($1)) }
        var crossings = 0
        for index in 1..<centered.count where (centered[index] >= 0) != (centered[index-1] >= 0) { crossings += 1 }
        guard (3...54).contains(crossings), (1.55...8.5).contains(peak/rms) else { return nil }

        // Use the first strong periodic peak in the typical voiced range.
        var previous:Float = 0, rising = false
        for lag in 16...104 {
            var dot:Float = 0, a:Float = 0, b:Float = 0
            for index in lag..<centered.count {
                let left = centered[index], right = centered[index-lag]
                dot += left*right; a += left*left; b += right*right
            }
            let correlation = dot / max(sqrt(a*b),0.000001)
            if rising && correlation < previous && previous >= 0.66 {
                return Voicing(rms:rms,period:lag-1)
            }
            rising = correlation > previous
            previous = correlation
        }
        return nil
    }

    // Search around the predicted playback position to cover device latency.
    static func matchesPlayback(_ frame:[Float],reference:[Float],expectedStart:Int) -> Bool {
        guard frame.count == frameSize else { return false }
        let lower = max(0,expectedStart-3_200), upper = min(reference.count-frameSize,expectedStart+1_280)
        guard lower <= upper else { return false }
        let mean = frame.reduce(0,+) / Float(frameSize)
        let centered = frame.map { $0 - mean }
        var energy:Float = 0
        for index in stride(from:0,to:frameSize,by:4) { energy += centered[index]*centered[index] }
        guard energy > 0.0001 else { return false }
        for offset in stride(from:lower,through:upper,by:4) {
            var dot:Float = 0, sum:Float = 0, refEnergy:Float = 0
            for index in stride(from:0,to:frameSize,by:4) {
                let sample = reference[offset+index]
                dot += centered[index]*sample; sum += sample; refEnergy += sample*sample
            }
            refEnergy -= sum*sum/Float(frameSize/4)
            if refEnergy > 0.0001 && dot*dot >= 0.56 * energy * refEnergy { return true }
        }
        return false
    }
}

// The tap keeps a rolling prefix until a speech onset is admitted. Afterwards
// the same tap feeds the normal turn buffer, keeping the first syllables.
private final class ReplyCapture: @unchecked Sendable {
    private let lock = NSLock()
    private var ring:[Float]
    private var frames = 0
    private var finished = false
    private var turn:VoiceSamples?
    let rate:Double
    let frameLength:Int

    private let measureTiming: Bool
    private var frameClock: (frame: Int, seconds: Double)?
    init(rate:Double, measureTiming:Bool = false) throws {
        guard rate.isFinite, (8_000...192_000).contains(rate) else { throw VoiceIssue.input }
        self.rate = rate
        self.measureTiming = measureTiming
        frameLength = Int((rate * Double(ReplySpeechGate.frameSize) / Double(ReplySpeechGate.rate)).rounded())
        ring = Array(repeating:0,count:Int(rate * 0.48))
    }

    func add(_ buffer:AVAudioPCMBuffer, at time:AVAudioTime){
        guard buffer.format.sampleRate == rate, let channel = buffer.floatChannelData?[0] else { return }
        let current:VoiceSamples? = lock.withLock {
            if let turn { return turn }
            if measureTiming {
                frameClock = time.isHostTimeValid ? (frames, AVAudioTime.seconds(forHostTime: time.hostTime)) : nil
            }
            for index in 0..<Int(buffer.frameLength) {
                ring[frames % ring.count] = channel[index*buffer.stride]
                frames += 1
            }
            return nil
        }
        current?.add(buffer, at:time)
    }

    func estimatedTime(forFrame frame: Int) -> Double? {
        lock.withLock { frameClock.map { $0.seconds + Double(frame-$0.frame)/rate } }
    }

    var position:Int { lock.withLock { frames } }
    func complete(){ lock.withLock { finished = true } }
    func read(from:Int) -> (start:Int, samples:[Float], finished:Bool) {
        lock.withLock {
            let start = max(from,frames-ring.count)
            let end = start + (frames-start)/frameLength*frameLength
            return (start,(start..<end).map { ring[$0 % ring.count] },finished)
        }
    }

    func beginTurn(keepPrefix:Bool, confirmed:Bool) throws -> VoiceSamples {
        let samples = try VoiceSamples(rate:rate,detectPause:true,earlyTranscription:true,measureTiming:measureTiming)
        lock.withLock {
            let count = keepPrefix ? min(frames,Int(rate * 0.40)) : 0
            let prefix = ((frames-count)..<frames).map { ring[$0 % ring.count] }
            samples.prime(prefix,confirmed:confirmed)
            turn = samples
            ring.removeAll(keepingCapacity:false)
        }
        return samples
    }
}

enum VoiceIssue: LocalizedError {
    case permission,input,output,offline
    var errorDescription:String? {
        switch self {
        case .permission: "Allow microphone access to dictate. You can still type."
        case .input: "No usable audio. Check the input device and try again."
        case .output: "Could not play this answer. Check the audio output."
        case .offline: "This AI or audio capability is unavailable. Check Rig Settings."
        }
    }
}

// Chat and Code use the same endpoint format, with independent approvals.
struct WorkChatRoute: Equatable {
    // These are requirements on a provider's reply, distinct from the
    // requested model name. The daemon verifies the actual response.
    struct Pin: Equatable {
        let reportedModel, deploymentRevision: String?

        init?(_ fields: Record) {
            guard !fields.isEmpty, Set(fields.keys).isSubset(of: ["reportedModel", "deploymentRevision"]) else { return nil }
            if let raw = fields["reportedModel"] {
                guard let value = raw as? String, value.utf16.count <= 160, !value.contains("://"),
                      value.range(of: #"\A[\p{L}\p{N}][\p{L}\p{N}._:/@+-]*(?: [\p{L}\p{N}._:/@+-]+)*\z"#,
                                  options: .regularExpression) != nil else { return nil }
                reportedModel = value
            } else { reportedModel = nil }
            if let raw = fields["deploymentRevision"] {
                guard let value = raw as? String, value.utf8.count <= 128,
                      value.range(of: #"\A[A-Za-z0-9][A-Za-z0-9._:-]*\z"#,
                                  options: .regularExpression) != nil else { return nil }
                deploymentRevision = value
            } else { deploymentRevision = nil }
        }

        var label: String {
            [reportedModel.map { "Required reported model · " + $0 },
             deploymentRevision.map { "Required deployment revision · " + $0 }]
                .compactMap { $0 }.joined(separator: "\n")
        }
    }

    struct Endpoint: Equatable {
        let model, destination: String
        let pin: Pin?

        init?(_ record: Record) {
            let model = record.str("model"), destination = record.str("destination")
            guard Set(record.keys).isSubset(of: ["model", "destination", "pin"]),
                  !model.isEmpty, model == model.trimmingCharacters(in:.whitespacesAndNewlines), model.utf16.count <= 160,
                  model.rangeOfCharacter(from:.controlCharacters) == nil,
                  destination.utf8.count <= 2048, !destination.contains("\\"), destination.rangeOfCharacter(from:.whitespacesAndNewlines) == nil,
                  destination.rangeOfCharacter(from:.controlCharacters) == nil,
                  let url = URLComponents(string:destination), let host = url.host, !host.isEmpty,
                  url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
                  url.scheme == "https" || url.scheme == "http" && ["localhost","127.0.0.1","[::1]","::1"].contains(host)
            else { return nil }
            if let raw = record["pin"] {
                guard let fields = raw as? Record, let value = Pin(fields) else { return nil }
                pin = value
            } else { pin = nil }
            self.model = model
            self.destination = destination
        }
    }

    struct Endpoints: Equatable {
        let primary: Endpoint
        let fallback: Endpoint?

        init?(_ record: Record) {
            guard let primary = Endpoint(record.filter { $0.key != "fallback" }) else { return nil }
            // Reject the entire offer if either endpoint or its required
            // identity is malformed. A pin alone does not create a new route.
            if let raw = record["fallback"] {
                guard let fields = raw as? Record, let alternate = Endpoint(fields),
                      alternate.destination != primary.destination || alternate.model != primary.model else { return nil }
                fallback = alternate
            } else { fallback = nil }
            self.primary = primary
        }
    }

    let revision, approval: String
    let primary: Endpoint
    let fallback: Endpoint?
    var model: String { primary.model }
    var destination: String { primary.destination }

    init?(_ record: Record?, revision: String?) {
        guard let record, let revision, let endpoints = Endpoints(record.filter { $0.key != "approval" }) else { return nil }
        let approval = record.str("approval")
        guard approval.utf8.count == 64, approval.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
        else { return nil }
        self.revision = revision
        self.primary = endpoints.primary
        self.fallback = endpoints.fallback
        self.approval = approval
    }
}

@MainActor
@Observable
final class NativeVoice {
    private struct TranscriptJob {
        let id:UUID
        let task:Task<String,Error>
    }
    private struct EarlyTranscript {
        let marker:Int
        let job:TranscriptJob
    }
    let trialTimings = VoiceTrialTimings()
    static let conversationLimit = 5
    static let workConversationLimit = 25
    private(set) var phase = "Idle"
    var speaking = false
    var sendAfter = false
    var includeCheckpoint = false
    var allowInterruptions = false
    private(set) var canChat = false
    private(set) var canTranscribe = false
    private(set) var canSpeak = false
    private(set) var canRewrite = false
    private(set) var chatDestination = ""
    private(set) var revision: String?
    private(set) var remote = false
    private(set) var talkLocal = false
    // Display labels supplied in transcription, Chat, playback order. A
    // label can include a second provider and must be shown in full.
    private(set) var talkDestinations: [String] = []
    var canReviewConversation: Bool { revision != nil && talkDestinations.count == 3 }
    var transcriptionDestination: String? {
        guard canTranscribe, canReviewConversation, talkDestinations[0] != "Disabled" else { return nil }
        return talkDestinations[0]
    }
    var playbackDestination: String? {
        guard canSpeak, canReviewConversation, talkDestinations[2] != "Disabled" else { return nil }
        return talkDestinations[2]
    }
    private(set) var audioLocal = false
    private(set) var transcribeLocal = false
    private(set) var workCommandsLocal = false
    private(set) var speakLocal = false
    private var chatLocal = false
    private(set) var workChat: WorkChatRoute?
    private(set) var activeWorkChat: WorkChatRoute?
    private(set) var workCode: WorkChatRoute?
    private(set) var activeWorkCode: WorkChatRoute?

    func admitsWorkChat(_ selected: WorkChatRoute?) -> Bool {
        guard revision != nil, canTranscribe, canSpeak else { return false }
        guard let selected else { return talkLocal || workCommandsLocal }
        return !talkLocal && audioLocal && canChat && selected == workChat && selected.revision == revision
    }

    func admitsWorkCode(_ selected: WorkChatRoute?) -> Bool {
        guard let selected else { return true }
        return audioLocal && canTranscribe && canSpeak && selected == workCode && selected.revision == revision
    }

    private var localConversationAudio: Bool {
        talkLocal || workConversation && admitsWorkChat(activeWorkChat)
    }
    private var statusID = UUID()
    private(set) var issue = ""
    private(set) var conversationEnded = false
    private(set) var generation = UUID()
    private var timer:Task<Void,Never>?
    @ObservationIgnored private var spokenRead: (id: UUID, cancel: () -> Void)?
    private var engine:AVAudioEngine?
    private var capture:VoiceSamples?
    private var transcription:TranscriptJob?
    private var earlyTranscript:EarlyTranscript?
    private var rejectedEarlyMarker:Int?
    private var player:AVAudioPlayer?
    private var replyPlayer:AVAudioPlayerNode?
    private var interruptThisConversation = false
    private(set) var listeningDuringReply = false
    private(set) var interruptionsUnavailable = false
    private var workConversation = false
    private(set) var capturingInterruption = false
    private(set) var interruptedWithoutRequest = false
    private var submit:((String)->Void)?
    private var conversation:((String)->Void)?
    private(set) var turnsLeft = 0
    struct PanelCapture {
        let turns: Int
        let current: @MainActor () -> Bool
    }
    @ObservationIgnored private var panelCapture: PanelCapture?
    var conversing: Bool { conversation != nil }
    var idle:Bool { phase == "Idle" }
    var reading:Bool { phase == "Preparing audio" || phase == "Speaking" }
    var recording:Bool { phase == "Recording" }
    var microphoneOn:Bool { recording || listeningDuringReply }
    var requested:Bool { Bridge.clientEnvironment["RIG_MAC_VOICE"] == "1" }
    var ready: Bool { canTranscribe }

    static func text(_ action:String,_ data:Data, revision: String? = nil) async throws -> String {
        try await textReply(action, data, revision: revision).text
    }

    static func textReply(_ action: String, _ data: Data, revision: String?) async throws -> (text: String, fallbackModel: String?) {
        let reply = try await Bridge.transport(data, voice: action, revision: revision)
        guard let result = try JSONSerialization.jsonObject(with: reply) as? Record,
              !result.str("text").isEmpty else { throw VoiceIssue.offline }
        let fallback = result["usedFallback"] as? Bool == true ? result.str("model") : nil
        return (result.str("text"), fallback)
    }
    func check() async {
        let id = UUID()
        statusID = id
        let data = try? await Bridge.transport(Data("{}".utf8),voice:"status")
        guard statusID == id, !Task.isCancelled else { return }
        let fields = data.flatMap { (try? JSONSerialization.jsonObject(with: $0)) as? Record } ?? [:]
        applyStatus(fields)
        if data == nil && requested { issue = VoiceIssue.offline.localizedDescription }
        else if issue == VoiceIssue.offline.localizedDescription { issue = "" }
    }
    func applyStatus(_ fields:Record) {
        let legacy = fields["enabled"] as? Bool == true
        let chat = fields["chat"] as? Bool ?? legacy
        let transcribe = fields["transcribe"] as? Bool ?? legacy
        let speak = fields["speak"] as? Bool ?? legacy
        let rewrite = fields["rewrite"] as? Bool ?? legacy
        let newRemote = fields["remote"] as? Bool == true
        let newTalkLocal = fields["talkLocal"] as? Bool == true
        let stamp = fields.str("revision")
        let newRevision = UUID(uuidString: stamp)?.uuidString.lowercased() == stamp ? stamp : nil
        let newAudioLocal = fields["audioLocal"] as? Bool == true
        let newTranscribeLocal = newRevision != nil && transcribe &&
            (newAudioLocal || newTalkLocal || fields["transcribeLocal"] as? Bool == true)
        let newChatLocal = newRevision != nil && chat && fields["chatLocal"] as? Bool == true
        let newSpeakLocal = newRevision != nil && speak && fields["speakLocal"] as? Bool == true
        let commandsLocal = !newTalkLocal && newAudioLocal && newSpeakLocal && transcribe &&
            fields["workCommandsLocal"] as? Bool == true
        let offered = !newTalkLocal && newAudioLocal && chat && transcribe && speak
            ? WorkChatRoute(fields["workChat"] as? Record, revision:newRevision) : nil
        let codeRoute = newAudioLocal && transcribe && speak && fields["code"] as? Bool == true
            ? WorkChatRoute(fields["workCode"] as? Record, revision:newRevision) : nil
        let offeredCode = codeRoute?.approval == offered?.approval ? nil : codeRoute
        let changedWorkRoute = workConversation && (workChat != offered || workCode != offeredCode ||
            newAudioLocal != audioLocal || commandsLocal != workCommandsLocal)
        let destination = fields.str("chatDestination")
        let labels = fields["talkDestinations"] as? [String] ?? []
        let complete = labels.count == 3 && labels.allSatisfy {
            !$0.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty && $0.rangeOfCharacter(from:.controlCharacters) == nil
        }
        let destinations = complete ? labels : []
        if changedWorkRoute || revision != newRevision || canChat != chat || chatLocal != newChatLocal || chatDestination != destination || talkDestinations != destinations ||
            canTranscribe != transcribe || transcribeLocal != newTranscribeLocal || canSpeak != speak ||
            speakLocal != newSpeakLocal || remote != newRemote || talkLocal != newTalkLocal {
            cancel()
            // Sharing and automatic send/playback consent belong to this route only.
            includeCheckpoint = false
            sendAfter = false
            speaking = false
            allowInterruptions = false
        }
        let knownRoute = newRevision != nil || legacy && fields["chat"] == nil
        revision = newRevision
        canChat = knownRoute && chat
        canTranscribe = knownRoute && transcribe
        transcribeLocal = newTranscribeLocal
        canSpeak = knownRoute && speak
        canRewrite = knownRoute && rewrite
        chatDestination = destination
        talkDestinations = destinations
        remote = newRemote
        talkLocal = knownRoute && newTalkLocal
        audioLocal = newAudioLocal
        workCommandsLocal = commandsLocal
        chatLocal = newChatLocal
        speakLocal = newSpeakLocal
        workChat = offered
        workCode = offeredCode
        if !localConversationAudio { allowInterruptions = false }
    }
    private func releaseInput() {
        if let engine {
            engine.inputNode.removeTap(onBus:0)
            engine.stop()
        }
        engine = nil; capture = nil
    }

    // Only the read itself belongs to the microphone turn. Stopping audio
    // can abort a provider request without cancelling an unrelated save.
    func withSpokenRead<Value: Sendable>(owner: UUID,
        _ perform: @escaping @MainActor () async throws -> Value) async throws -> Value {
        try Task.checkCancellation()
        guard generation == owner, spokenRead == nil else { throw CancellationError() }
        let id = UUID()
        let job = Task<Value,Error> { @MainActor [weak self] in
            try Task.checkCancellation()
            guard let self, self.generation == owner, self.spokenRead?.id == id else { throw CancellationError() }
            return try await perform()
        }
        spokenRead = (id, { job.cancel() })
        // Keep Escape and the stop button available during a dictated
        // question as well as during transcription and playback.
        if idle { phase = "Waiting for reply" }
        defer {
            if spokenRead?.id == id {
                spokenRead = nil
                if phase == "Waiting for reply" { phase = "Idle" }
            }
        }
        let value = try await withTaskCancellationHandler {
            try await job.value
        } onCancel: { job.cancel() }
        try Task.checkCancellation()
        guard generation == owner, spokenRead?.id == id else { throw CancellationError() }
        return value
    }

    private func stopAudio() {
        generation = UUID()
        timer?.cancel(); timer = nil
        spokenRead?.cancel()
        spokenRead = nil
        // Keep the single local transcription slot occupied until the
        // worker settles. A connected transcription is cancelled above.
        earlyTranscript = nil
        rejectedEarlyMarker = nil
        if replyPlayer != nil { closeReplyInput() } else { releaseInput() }
        player?.stop();player = nil; submit = nil
        phase = "Idle"
    }
    func cancel(){
        panelCapture = nil
        conversation = nil
        workConversation = false
        activeWorkChat = nil
        activeWorkCode = nil
        trialTimings.clearTurn()
        capturingInterruption = false
        interruptedWithoutRequest = false
        conversationEnded = false
        interruptThisConversation = false
        interruptionsUnavailable = false
        turnsLeft = 0
        stopAudio()
    }
    func endConversation(){
        guard conversing else { return }
        cancel()
        conversationEnded = true
    }
    func reset(){
        cancel()
        includeCheckpoint = false; allowInterruptions = false; issue = ""
    }
    func startConversation(workSession:Bool = false, workChat selected:WorkChatRoute? = nil,
                           workCode:WorkChatRoute? = nil, panel:PanelCapture? = nil, _ completed:@escaping (String)->Void) {
        guard canTranscribe, canSpeak, idle, NSApp.isActive,
              workSession ? admitsWorkChat(selected) && admitsWorkCode(workCode) :
                  selected == nil && workCode == nil && (talkLocal || canReviewConversation) else { return }
        if let panel {
            guard workSession, selected == nil, workCode == nil, audioLocal, transcribeLocal, speakLocal,
                  !conversing, (1...4).contains(panel.turns), panel.current(),
                  AVCaptureDevice.authorizationStatus(for:.audio) == .authorized else { return }
        }
        panelCapture = panel
        workConversation = workSession
        activeWorkChat = selected
        activeWorkCode = workCode
        interruptedWithoutRequest = false
        conversation = completed
        interruptThisConversation = panel == nil && allowInterruptions && localConversationAudio && revision != nil
        turnsLeft = panel?.turns ?? (workSession ? Self.workConversationLimit : Self.conversationLimit)
        listenForTurn()
        if panel == nil, talkLocal || speakLocal || chatLocal,let revision {
            let token = generation
            Task { [weak self] in
                guard let self,self.conversing,self.talkLocal || self.speakLocal || self.chatLocal,
                      self.transcriptionIsCurrent(token,revision:revision) else { return }
                _ = try? await Bridge.transport(Data("{}".utf8),voice:"warm",revision:revision)
            }
        }
    }
    private func listenForTurn() {
        guard panelCapture?.current() != false else { cancel(); return }
        begin { [weak self] text in self?.completeTurn(text) }
    }
    private func completeTurn(_ text:String) {
        guard let completed = conversation, turnsLeft > 0 else { return }
        if capturingInterruption && text.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty {
            finishUnheardTurn()
            return
        }
        capturingInterruption = false
        if Self.isEndRequest(text) {
            endConversation()
            return
        }
        turnsLeft -= 1
        completed(text)
    }
    // An entire hands-free turn must be a stop request. Mentions of the
    // phrase, questions about it, and ordinary work requests stay in chat.
    nonisolated static func isEndRequest(_ text:String) -> Bool {
        guard text.utf8.count <= 256 else { return false }
        let normalized = text.folding(options:[.caseInsensitive,.diacriticInsensitive],
                                      locale:Locale(identifier:"en_US_POSIX"))
            .replacingOccurrences(of:"'",with:"").replacingOccurrences(of:"’",with:"")
        var tokens:[String] = []
        for part in normalized.split(whereSeparator:{ !$0.isLetter && !$0.isNumber }) {
            let word = String(part)
            if ["um","uh","erm"].contains(word) || tokens.last == word { continue }
            tokens.append(word)
        }
        guard (1...20).contains(tokens.count) else { return false }
        var words = tokens[...]
        let prefixes = [
            ["hey","rig"],["hi","rig"],["can","you"],["could","you"],["would","you"],["will","you"],
            ["can","we"],["could","we"],["i","want","you","to"],["id","like","you","to"],
            ["i","want","to"],["i","need","to"],["id","like","to"],["let","us"],
            ["lets"],["please"],["okay"],["ok"],["rig"],["no"]
        ]
        let suffixes = [["thank","you"],["for","now"],["thanks"],["please"],["now"],["rig"]]
        let verbs = ["end","stop","cancel","close","finish"]
        while !words.isEmpty {
            if let prefix = prefixes.first(where:{ words.starts(with:$0) }) {
                words = words.dropFirst(prefix.count)
            } else if let first = words.first,first.count < 4,let next = words.dropFirst().first,
                      (verbs.contains(next) || next == "please"), next.hasPrefix(first) {
                words = words.dropFirst()
            } else { break }
        }
        while let suffix = suffixes.first(where:{ words.suffix($0.count).elementsEqual($0) }) { words = words.dropLast(suffix.count) }
        if words.count > 4,let first = words.first,verbs.contains(first),
           words.prefix(2).elementsEqual(words.dropFirst(2).prefix(2)) { words = words.dropFirst(2) }
        if words.count > 2 && words.count.isMultiple(of:2) {
            let half = words.count/2
            if words.prefix(half).elementsEqual(words.suffix(half)) { words = words.prefix(half) }
        }
        let phrase = words.joined(separator:" ")
        if ["stop","cancel","end it","stop it","stop that","never mind","nevermind","enough",
            "thats enough","thats all","im done","we are done","were done","end of conversation",
            "and conversation","and the conversation","end the con versation","end con versation",
            "stop talking","stop talkin","stop listening","stop listenin","stop listning","stop recording",
            "stop talking to me","stop listening to me","goodbye","good bye","bye"].contains(phrase) { return true }
        guard let verb = words.first,verbs.contains(verb) else { return false }
        var target = words.dropFirst()
        if let first = target.first,["the","this","our","current"].contains(first) { target = target.dropFirst() }
        return ["conversation","chat","voice chat","voice session","call"].contains(target.joined(separator:" "))
    }
    func begin(_ completed:@escaping (String)->Void){
        guard canTranscribe, idle, NSApp.isActive else {return}
        stopAudio()
        conversationEnded = false
        phase = "Waiting for microphone"
        issue = ""
        let token = generation
        let handsFree = conversing
        Task { [self] in
            guard generation == token else { return }
            let permission: Bool
            if panelCapture != nil { permission = AVCaptureDevice.authorizationStatus(for:.audio) == .authorized }
            else { permission = await AVCaptureDevice.requestAccess(for:.audio) }
            guard generation == token, NSApp.isActive, panelCapture?.current() != false else {
                if generation == token { cancel() }
                return
            }
            do {
                guard permission else {throw VoiceIssue.permission}
                let engine = AVAudioEngine()
                let input = engine.inputNode
                let format = input.outputFormat(forBus:0)
                guard format.channelCount > 0,format.commonFormat == .pcmFormatFloat32 else {throw VoiceIssue.input}
                let samples = try VoiceSamples(rate:format.sampleRate,detectPause:handsFree,
                                               earlyTranscription:handsFree && localConversationAudio && revision != nil,
                                               measureTiming:workConversation && trialTimings.enabled)
                Self.install(input,format,samples)
                self.engine = engine
                try engine.start()
                armCapture(samples,handsFree:handsFree,completed:completed)
            } catch {
                cancel()
                issue = ((error as? VoiceIssue) ?? .input).localizedDescription
            }
        }
    }
    private func armCapture(_ samples:VoiceSamples,handsFree:Bool,completed:@escaping (String)->Void){
        capture = samples
        submit = completed
        phase = "Recording"
        let token = generation
        timer = Task { [weak self] in
            let clock = ContinuousClock()
            let deadline = clock.now + .seconds(29)
            do {
                if handsFree {
                    while clock.now < deadline {
                        guard let self,self.generation == token else { return }
                        guard NSApp.isActive,self.engine?.isRunning == true,self.panelCapture?.current() != false else { self.cancel();return }
                        if samples.pauseDetected,self.finishCapture(requireQuiet:samples.usesEarlyTranscription) { return }
                        self.startEarlyTranscript(samples,token:token)
                        try await Task.sleep(for:.milliseconds(samples.usesEarlyTranscription ? 30:60))
                    }
                } else { try await clock.sleep(until:deadline) }
            } catch { return }
            guard let self,self.generation == token else { return }
            if !self.finishCapture(requireQuiet:samples.usesEarlyTranscription) {
                self.finishUnheardTurn()
                self.issue = samples.heardSpeech ? "Recording limit reached. Nothing sent." : "No speech detected. Conversation ended."
            }
        }
    }
    // AVAudioEngine invokes the tap on its audio thread.
    nonisolated private static func install(_ input:AVAudioInputNode,_ format:AVAudioFormat,_ samples:VoiceSamples){
        input.installTap(onBus:0,bufferSize:2048,format:format){ buffer,time in samples.add(buffer, at:time) }
    }
    private func transcriptionIsCurrent(_ token:UUID,revision modelRevision:String?) -> Bool {
        generation == token && revision == modelRevision && NSApp.isActive && panelCapture?.current() != false
    }
    private func newTranscript(_ input:VoiceSamples.Input,token:UUID,revision modelRevision:String?,builtinOnly:Bool) -> TranscriptJob {
        let id = UUID()
        let task = Task { [weak self] () async throws -> String in
            defer { if self?.transcription?.id == id { self?.transcription = nil } }
            guard let self,self.transcriptionIsCurrent(token,revision:modelRevision),
                  !builtinOnly || self.localConversationAudio && modelRevision != nil else { throw CancellationError() }
            let wav = try await Task.detached(priority:.userInitiated) { try input.wav() }.value
            guard self.transcriptionIsCurrent(token,revision:modelRevision) else { throw CancellationError() }
            if self.transcribeLocal {
                return try await Self.text("transcribe",wav,revision:modelRevision)
            }
            return try await self.withSpokenRead(owner:token) {
                try await Self.text("transcribe",wav,revision:modelRevision)
            }
        }
        let job = TranscriptJob(id:id,task:task)
        transcription = job
        return job
    }
    private func startEarlyTranscript(_ capture:VoiceSamples,token:UUID){
        guard capture.usesEarlyTranscription,conversing,recording,localConversationAudio,let revision,
              transcriptionIsCurrent(token,revision:revision),earlyTranscript == nil,transcription == nil,
              let preview = capture.earlyAudio(excluding:rejectedEarlyMarker) else { return }
        let length = Int(preview.input.rate*Double(ReplySpeechGate.frameSize)/Double(ReplySpeechGate.rate))
        let start = max(0,preview.marker-20*length), end = preview.marker-length
        var gate = ReplySpeechGate()
        var voiced = false
        if start <= end {
            for offset in stride(from:start,through:end,by:length) {
                if gate.observe(Self.speechFrame(preview.input.samples,offset:offset,length:length)) {
                    voiced = true
                    break
                }
            }
        }
        guard voiced else { rejectedEarlyMarker = preview.marker;return }
        let job = newTranscript(preview.input,token:token,revision:revision,builtinOnly:true)
        earlyTranscript = EarlyTranscript(marker:preview.marker,job:job)
    }
    func finish(){
        _ = finishCapture(requireQuiet:capture?.usesEarlyTranscription == true)
    }
    func dismissInterruption() {
        guard workConversation, capturingInterruption else { return }
        finishUnheardTurn()
    }
    private func finishUnheardTurn() {
        let recoverable = workConversation && capturingInterruption
        cancel()
        interruptedWithoutRequest = recoverable
    }
    @discardableResult
    private func finishCapture(requireQuiet:Bool) -> Bool {
        guard recording,let capture,let submit else { return true }
        guard NSApp.isActive else { cancel();return true }
        let endpoint = requireQuiet ? capture.sealAtEndpoint():nil
        if requireQuiet && endpoint == nil { return false }
        if conversing && !capture.heardSpeech {
            finishUnheardTurn()
            issue = "No speech detected. Start a new conversation to try again."
            return true
        }
        if workConversation && trialTimings.enabled { trialTimings.captured(end:capture.lastTimedActivity) }
        timer?.cancel(); timer = nil
        releaseInput()
        self.submit = nil
        let token = generation
        let modelRevision = revision
        let provisional = earlyTranscript
        earlyTranscript = nil
        phase = "Transcribing"
        Task {
            do{
                let text:String
                if let provisional,endpoint?.canReuse(provisional.marker) == true {
                    // A failure on this prefix is the result for this
                    // utterance. Do not retry the same audio.
                    text = try await provisional.job.task.value
                } else {
                    // A resumed word changed the input. Let any earlier
                    // request settle before one request for the full turn.
                    if let active = transcription { _ = await active.task.result }
                    guard transcriptionIsCurrent(token,revision:modelRevision) else { throw CancellationError() }
                    text = try await newTranscript(capture.audio(),token:token,revision:modelRevision,
                                                   builtinOnly:requireQuiet).task.value
                }
                guard transcriptionIsCurrent(token,revision:modelRevision) else {
                    if generation == token { cancel() }
                    return
                }
                phase = "Idle"
                submit(text)
            }catch{
                guard generation == token else {return}
                if error is CancellationError { cancel(); return }
                finishUnheardTurn()
                issue = VoiceIssue.input.localizedDescription
                await check()
            }
        }
        return true
    }

    typealias TrendCheck = @MainActor () async throws -> Void

    func reply(_ answer:String, allowInterruption:Bool = true, verifyTrend:TrendCheck? = nil) {
        guard conversing else { return }
        play(answer,continueConversation:true, allowInterruption:allowInterruption,verifyTrend:verifyTrend)
    }
    func read(_ answer:String, verifyTrend:TrendCheck? = nil) {
        play(answer,continueConversation:false,verifyTrend:verifyTrend)
    }
    private func closeReplyInput() {
        guard let replyPlayer else { return }
        replyPlayer.stop()
        self.replyPlayer = nil
        listeningDuringReply = false
        releaseInput()
    }

    private func openReplyInput(_ data:Data) throws -> (ReplyCapture,[Float],Int){
        let (audio,reference) = try Self.replyPCM(data)
        let engine = AVAudioEngine(), input = engine.inputNode
        let hardware = input.inputFormat(forBus:0)
        guard hardware.channelCount > 0,hardware.sampleRate > 0 else { throw VoiceIssue.input }
        try input.setVoiceProcessingEnabled(true)
        guard input.isVoiceProcessingEnabled,engine.outputNode.isVoiceProcessingEnabled else { throw VoiceIssue.input }
        input.isVoiceProcessingBypassed = false
        input.isVoiceProcessingAGCEnabled = false
        let format = input.outputFormat(forBus:0)
        guard format.channelCount > 0,format.commonFormat == .pcmFormatFloat32 else { throw VoiceIssue.input }
        let reply = try ReplyCapture(rate:format.sampleRate,measureTiming:workConversation && trialTimings.enabled)
        let player = AVAudioPlayerNode()
        engine.attach(player)
        engine.connect(player,to:engine.mainMixerNode,format:audio.format)
        Self.installReply(input,format,reply)
        var started = false
        defer {
            if !started {
                engine.stop()
                input.removeTap(onBus:0)
            }
        }
        try engine.start()
        guard engine.isRunning,input.isVoiceProcessingEnabled,!input.isVoiceProcessingBypassed else { throw VoiceIssue.input }
        let origin = reply.position
        player.scheduleBuffer(audio,at:nil,options:[],completionCallbackType:.dataPlayedBack){ _ in reply.complete() }
        player.play()
        self.engine = engine
        replyPlayer = player
        listeningDuringReply = true
        phase = "Speaking"
        started = true
        return (reply,reference,origin)
    }
    nonisolated private static func installReply(_ input:AVAudioInputNode,_ format:AVAudioFormat,_ samples:ReplyCapture){
        input.installTap(onBus:0,bufferSize:1024,format:format){ buffer,time in samples.add(buffer, at:time) }
    }

    private func playWithInterruptions(_ data:Data,token:UUID,revision modelRevision:String?, final:Bool) async throws -> Bool {
        guard interruptThisConversation,localConversationAudio,allowInterruptions,turnsLeft>0,
              AVCaptureDevice.authorizationStatus(for:.audio) == .authorized else { return false }
        let measuring = workConversation && trialTimings.enabled
        let signal = measuring ? Self.firstSignalTime(data) : nil
        guard let (reply,reference,origin) = try? openReplyInput(data) else {
            interruptThisConversation = false
            interruptionsUnavailable = true
            return false
        }
        var position = origin
        var gate = ReplySpeechGate()
        var observedPlayback = false
        let deadline = ContinuousClock.now + .seconds(reference.count/ReplySpeechGate.rate+2)
        while true {
            guard !Task.isCancelled,generation == token,revision == modelRevision,NSApp.isActive else {
                if generation == token { cancel() }
                throw CancellationError()
            }
            guard let engine,engine.isRunning,engine.inputNode.isVoiceProcessingEnabled,
                  !engine.inputNode.isVoiceProcessingBypassed, engine.outputNode.isVoiceProcessingEnabled,
                  ContinuousClock.now < deadline else {
                closeReplyInput()
                interruptThisConversation = false
                interruptionsUnavailable = true
                return false
            }
            if !observedPlayback, let signal, let player = replyPlayer,
               let render = player.lastRenderTime, render.isHostTimeValid,
               let playhead = player.playerTime(forNodeTime:render), playhead.isSampleTimeValid, playhead.sampleRate > 0 {
                let played = Double(playhead.sampleTime)/playhead.sampleRate
                if played >= signal {
                    trialTimings.playbackObserved(at: AVAudioTime.seconds(forHostTime:render.hostTime) - (played-signal))
                    observedPlayback = true
                }
            }
            let update = reply.read(from:position)
            if update.start != position { gate = ReplySpeechGate() }
            position = update.start + update.samples.count
            var interrupted = false
            var onset: Double?
            for offset in stride(from:0,to:update.samples.count,by:reply.frameLength) {
                let frame = Self.speechFrame(update.samples,offset:offset,length:reply.frameLength)
                let relative = update.start+offset-origin
                let expected = Int(Double(relative) * Double(ReplySpeechGate.rate) / reply.rate)
                let echo = ReplySpeechGate.matchesPlayback(frame,reference:reference,expectedStart:expected)
                if gate.observe(frame,playbackEcho:echo) {
                    interrupted = true
                    if measuring, let offsetFrames = gate.firstVoicedOffset {
                        onset = reply.estimatedTime(forFrame:update.start+offset+offsetFrames*reply.frameLength)
                    }
                    break
                }
            }
            if update.finished && !interrupted && !final {
                // Close the microphone while synthesizing the next part.
                // Only the end of the full reply starts an ordinary turn.
                closeReplyInput()
                return true
            }
            if interrupted || update.finished {
                replyPlayer?.stop()
                if measuring, interrupted, !update.finished { trialTimings.stopped(onset:onset, at:voiceHostSeconds()) }
                let samples = try reply.beginTurn(keepPrefix:interrupted || gate.hasCandidate,confirmed:interrupted)
                replyPlayer = nil
                listeningDuringReply = false
                capturingInterruption = workConversation && interrupted
                armCapture(samples,handsFree:true){ [weak self] text in self?.completeTurn(text) }
                return true
            }
            try await Task.sleep(for:.milliseconds(25))
        }
    }

    private static func speechFrame(_ samples:[Float],offset:Int,length:Int) -> [Float] {
        (0..<ReplySpeechGate.frameSize).map { index in
            let start = offset + index*length/ReplySpeechGate.frameSize
            let end = offset + (index+1)*length/ReplySpeechGate.frameSize
            return samples[start..<end].reduce(0,+) / Float(end-start)
        }
    }
    private struct ReplyPCM {
        let bytes: UnsafeRawBufferPointer
        let rate: Int
        let count: Int
        init(_ bytes: UnsafeRawBufferPointer) throws {
            guard bytes.count > 44, bytes.count <= 8_388_608 else { throw VoiceIssue.output }
            func u16(_ i:Int) -> Int { Int(bytes[i]) | Int(bytes[i+1])<<8 }
            func u32(_ i:Int) -> Int { u16(i) | u16(i+2)<<16 }
            func tag(_ i:Int,_ value:String) -> Bool { bytes[i..<i+4].elementsEqual(value.utf8) }
            let rate = u32(24), size = u32(40)
            guard tag(0,"RIFF"),u32(4)==bytes.count-8,tag(8,"WAVE"),tag(12,"fmt "),
                  u32(16)==16,u16(20)==1,u16(22)==1,u16(34)==16,
                  rate==16_000 || rate==24_000,u32(28)==2*rate,u16(32)==2,
                  tag(36,"data"),size==bytes.count-44,size.isMultiple(of:2),size/2<=rate*60 else { throw VoiceIssue.output }
            self.bytes = bytes
            self.rate = rate
            self.count = size/2
        }
        func sample(_ i: Int) -> Int16 {
            let offset = 44+2*i
            return Int16(bitPattern: UInt16(bytes[offset]) | UInt16(bytes[offset+1]) << 8)
        }
    }

    private static func replyPCM(_ data:Data) throws -> (AVAudioPCMBuffer,[Float]){
        try data.withUnsafeBytes { (bytes:UnsafeRawBufferPointer) in
            let pcm = try ReplyPCM(bytes)
            guard let format = AVAudioFormat(standardFormatWithSampleRate:Double(pcm.rate),channels:1),
                  let audio = AVAudioPCMBuffer(pcmFormat:format,frameCapacity:AVAudioFrameCount(pcm.count)),
                  let samples = audio.floatChannelData?[0] else { throw VoiceIssue.output }
            audio.frameLength = audio.frameCapacity
            for i in 0..<pcm.count { samples[i] = Float(pcm.sample(i)) / 32768 }
            let stride = pcm.rate/ReplySpeechGate.rate
            let reference = (0..<pcm.count/stride).map { i in
                UnsafeBufferPointer(start:samples+i*stride,count:stride).reduce(0,+) / Float(stride)
            }
            return (audio,reference)
        }
    }

    // Find the first sample over -60 dBFS so leading digital silence is excluded.
    static func firstSignalTime(_ data: Data) -> Double? {
        data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
            guard let pcm = try? ReplyPCM(bytes),
                  let first = (0..<pcm.count).first(where:{ abs(Int(pcm.sample($0))) >= 33 }) else { return nil }
            return Double(first)/Double(pcm.rate)
        }
    }

    // Connected speech accepts 1,600 Unicode scalars per request. The local
    // engines measure UTF-16 and need a shorter echo reference for barge-in.
    nonisolated static func speechParts(_ answer:String, local:Bool) -> [String]? {
        guard !answer.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,
              !answer.utf8.contains(0), answer.utf16.count <= 8192 else { return nil }
        let limit = local ? 540 : 1600
        if (local ? answer.utf16.count : answer.unicodeScalars.count) <= limit { return [answer] }
        let text = local ? answer.replacingOccurrences(of:#"\[\[[\s\S]*?\]\]"#,with:" ",options:.regularExpression) : answer
        var parts:[String] = []
        var start = text.startIndex
        while start < text.endIndex {
            var end = start, word = start, sentence = start, length = 0
            while end < text.endIndex {
                let character = text[end]
                let width = local ? character.utf16.count : character.unicodeScalars.count
                if length + width > limit { break }
                length += width
                end = text.index(after:end)
                if length >= limit/2 {
                    if character.isWhitespace { word = end }
                    if character.isNewline || (".?!…".contains(character) && (end == text.endIndex || text[end].isWhitespace)) {
                        sentence = end
                    }
                }
            }
            guard end > start else { return nil }
            if end < text.endIndex {
                if sentence > start { end = sentence }
                else if word > start { end = word }
            }
            let part = String(text[start..<end])
            if !part.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty { parts.append(part) }
            start = end
        }
        return parts.isEmpty ? nil : parts
    }

    private func play(_ answer:String,continueConversation:Bool, allowInterruption:Bool = true, verifyTrend:TrendCheck? = nil) {
        guard canSpeak, !answer.isEmpty, NSApp.isActive else {return}
        if continueConversation { stopAudio() } else { cancel() }
        let token = generation
        let modelRevision = revision
        phase = "Preparing audio"
        timer = Task { [weak self] in
            do{
                guard let self else { return }
                guard let parts = Self.speechParts(answer,local:self.speakLocal) else { throw VoiceIssue.output }
                @MainActor func checkOwner() throws {
                    guard !Task.isCancelled, self.generation == token, self.revision == modelRevision,
                          self.panelCapture?.current() != false,
                          verifyTrend == nil || (self.audioLocal && self.speakLocal),
                          self.canSpeak, NSApp.isActive, !continueConversation || self.conversing
                    else { throw CancellationError() }
                }
                for (index, part) in parts.enumerated() {
                    try checkOwner()
                    let final = index == parts.count - 1
                    self.phase = "Preparing audio"
                    let request = try JSONEncoder().encode(["text":part])
                    let data = try await Bridge.transport(request,voice:"speak",revision:modelRevision)
                    try checkOwner()
                    // A refresh, a moved panel or a changed source during
                    // local synthesis must stop playback before it starts.
                    if let verifyTrend {
                        try await verifyTrend()
                        try checkOwner()
                    }
                    if continueConversation,allowInterruption,try await self.playWithInterruptions(data,token:token,revision:modelRevision,final:final) {
                        if final || self.recording { return }
                        continue
                    }
                    try checkOwner()
                    let player = try AVAudioPlayer(data:data)
                    var signal = self.workConversation && self.trialTimings.enabled ? Self.firstSignalTime(data) : nil
                    guard player.play() else {throw VoiceIssue.output}
                    self.player = player; self.phase = "Speaking"
                    while player.isPlaying {
                        try checkOwner()
                        let played = player.currentTime
                        if let first = signal, played > 0, played >= first {
                            self.trialTimings.playbackObserved(at:voiceHostSeconds() - (played-first))
                            signal = nil
                        }
                        try await Task.sleep(for:.milliseconds(signal == nil ? 60 : 10))
                    }
                    try checkOwner()
                    self.player = nil
                    if continueConversation && self.conversing && self.turnsLeft > 0 && final {
                        self.stopAudio()
                        self.listenForTurn()
                    } else if final { self.cancel() }
                }
            }catch{
                guard let self,self.generation == token else {return}
                self.cancel()
                if error is CancellationError { return }
                self.issue = VoiceIssue.output.localizedDescription
                await self.check()
            }
        }
    }
}
