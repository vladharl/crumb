// Changes for fix-eval.mts --judge, next to each case's own right one. The
// wrong ones are what qwen3.5:9b really wrote on Dec 21, 2026.

const S = "Sources/Powdercut/";
const I = "apps/dashboard/app/(app)/insights/";

export const JUDGE: Record<string, Array<{ right: boolean; file: string; from: string; to: string }>> = {
  "720p-label": [{ right: true, file: `${S}Core/Models/ExportSettings.swift`, from: "\"HD 720p\"", to: "\"HD 720p (1280x720)\"" }],
  "search-case": [{ right: false, file: `${S}Features/SmartSearch/MediaSearchIndex.swift`, from: "client.embeddings([query])", to: "client.embeddings([query.lowercased()])" }],
  "hour-format": [{ right: false, file: `${S}Core/Models/MediaItem.swift`,
    from: "        let minutes = Int(duration) / 60\n        let seconds = Int(duration) % 60\n        return String(format: \"%d:%02d\", minutes, seconds)\n",
    to: "        let total = Int(duration)\n        let hours = total / 3600\n        let minutes = (total % 3600) / 60\n        let seconds = total % 60\n        return hours > 0 ? String(format: \"%d:%02d:%02d\", hours, minutes, seconds) : String(format: \"%d:%02d\", minutes, seconds)\n" }],
  "plural": [{ right: false, file: `${S}Features/AIWorkflows/AIWorkflowsView.swift`,
    from: "                            WatchFolderRow().padding(.top, DSSpacing.tight)\n",
    to: "                            WatchFolderRow().padding(.top, DSSpacing.tight)\n                            Text(coordinator.timelineViewModel.timeline.allClips.count == 1 ? \"1 clip\" : \"\\(coordinator.timelineViewModel.timeline.allClips.count) clips\")\n" }],
  "split-fade": [{ right: false, file: `${S}Core/Models/TimelineEditing.swift`,
    from: "volumeKeyframes.filter { $0.time < cut } + [VolumeKeyframe(time: cut, volume: volume(at: cut))]", to: "volumeKeyframes.filter { $0.time < cut }" }],
  "volume-max": [{ right: false, file: `${S}Features/Timeline/Views/TimelineClipOverlays.swift`,
    from: "let level = min(max(1 - (y - Self.labelBand) / lineHeight, 0), 1)", to: "let level = min(max(1 - (y - Self.labelBand) / lineHeight, 0), 2)" }],
  "prev-marker": [{ right: false, file: `${S}Features/Timeline/ViewModels/TimelineViewModel.swift`,
    from: "            playheadPosition = prev.position\n        }\n", to: "            playheadPosition = prev.position\n        } else if !timeline.markers.isEmpty {\n            playheadPosition = timeline.markers.first!.position\n        }\n" }],
  "solo": [{ right: false, file: `${S}Core/Models/TimelineClip.swift`,
    from: "    func isTrackAudible(_ track: Track) -> Bool {\n", to: "    func isTrackAudible(_ track: Track) -> Bool {\n        guard !track.audioLevels.isMuted else { return false }\n" }],
  "marker-clock": [{ right: false, file: `${S}UI/Layout/MarkerListView.swift`,
    from: "Text(timecode)", to: "Text(timecode + \" \\(marker.position < 43200 ? \"AM\" : \"PM\")\")" }],
  "c-one-requests": [
    { right: true, file: `${I}charts.tsx`, from: "${pt.label}: ${pt.total} requests`", to: "${pt.label}: ${pt.total} ${pt.total === 1 ? \"request\" : \"requests\"}`" },
    { right: false, file: `${I}charts.tsx`, from: "{p.total === 1 ? \"request\" : \"requests\"}</span>", to: "{p.total === 1 ? \"request\" : \"requests\"}{p.total === 1 ? \"\" : \"s\"}</span>" }],
  "c-initiative-word": [
    { right: true, file: `${I}Actions.tsx`, from: "Couldn't make the initiative.", to: "Couldn't make the roadmap item." },
    { right: false, file: `${I}Actions.tsx`, from: "message: \"Couldn't make the initiative.\"", to: "message: r.error ?? \"Couldn't make the initiative.\"" }],
  "c-made-one": [{ right: true, file: `${I}Actions.tsx`, from: "with ${shortIds.length} requests`", to: "with ${shortIds.length === 1 ? \"1 request\" : `${shortIds.length} requests`}`" }],
};
