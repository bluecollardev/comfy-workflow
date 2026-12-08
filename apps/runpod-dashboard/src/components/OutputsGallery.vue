<template>
  <div data-testid="outputs-gallery">
    <div v-if="!files.length" class="text-body-secondary small" data-testid="outputs-empty">{{ $t('outputs.none') }}</div>
    <div v-if="files.length && !hideZip" class="d-flex align-items-center gap-2 mb-2 small">
      <span class="text-body-secondary" data-testid="outputs-files-count">{{ totalShown > shownCount ? $t('outputs.filesOf', { n: shownCount, total: totalShown }) : $t('outputs.filesCount', { n: shownCount }) }}</span>
      <BButton v-if="savable" variant="outline-light" size="sm" class="ms-auto" data-testid="outputs-save-shared" @click="$emit('save', displayFiles)"><i class="fa-solid fa-hard-drive me-1"></i>{{ $t(saveOutput ? 'volumes.saveOutput' : 'volumes.saveShared') }}</BButton>
      <BButton variant="outline-light" size="sm" :class="{ 'ms-auto': !savable }" :disabled="!canZip || zipping || offline" :title="canZip ? '' : $t('outputs.zipApp')" data-testid="outputs-zip" @click="zip"><BSpinner v-if="zipping" small class="me-1" /><i v-else class="fa-solid fa-file-zipper me-1"></i>{{ $t('outputs.zip') }}</BButton>
      <span v-if="zipNote" class="text-body-secondary" data-testid="outputs-zip-note">{{ zipNote }}</span>
    </div>
    <div v-if="seqCount || groupCount || tempCount || dataFiles.length" class="d-flex align-items-center flex-wrap gap-2 mb-2 small" data-testid="outputs-seq-toolbar">
      <span v-if="seqCount" class="text-body-secondary" data-testid="outputs-seq-count">{{ $t('outputs.dpx.sequencesCount', { n: seqCount, open: openCount }) }}</span>
      <span v-if="groupCount" class="text-body-secondary" data-testid="outputs-group-count">{{ $t('outputs.group.groupsCount', { n: groupCount, open: groupOpenCount }) }}</span>
      <span class="ms-auto"></span>
      <BButton v-if="dataFiles.length && (!seqCount || dataSeqHidden)" variant="outline-light" size="sm" data-testid="outputs-data-button" @click="dataOpen = true"><i class="fa-solid fa-file-lines me-1"></i>{{ dataLabel }}</BButton>
      <BButton v-if="tempCount" variant="outline-light" size="sm" :aria-pressed="groupView.showTemp ? 'true' : 'false'" data-testid="outputs-temp-toggle" @click="setShowTemp(!groupView.showTemp)"><i class="fa-solid me-1" :class="groupView.showTemp ? 'fa-eye-slash' : 'fa-eye'"></i>{{ groupView.showTemp ? $t('outputs.group.hideTemp') : $t('outputs.group.showTemp') }} <span class="text-body-secondary">({{ tempCount }})</span></BButton>
      <BButton v-if="seqCount || groupCount" variant="outline-light" size="sm" data-testid="outputs-collapse-all" @click="setAll('collapsed')"><i class="fa-solid fa-compress me-1"></i>{{ $t('outputs.dpx.collapseAll') }}</BButton>
      <BButton v-if="seqCount || groupCount" variant="outline-light" size="sm" data-testid="outputs-expand-all" @click="setAll('expanded')"><i class="fa-solid fa-expand me-1"></i>{{ $t('outputs.dpx.expandAll') }}</BButton>
    </div>
    <div v-if="files.length" ref="galleryEl" class="gallery" :class="{ eyegrid: tiles.some((x) => x.eye) }">
      <div v-for="t in tiles" :key="t.key" class="cell" v-show="!eyeHidden(t) && !t.paired && !inSlots(t)" :class="{ wide: (t.kind === 'dpx' && t.frames.length > 1) || isGroup(t), seq: t.kind === 'dpx' && t.frames.length > 1, eyeempty: t.kind === 'eyeslot', eyecard: t.kind === 'eyecard' || t.kind === 'eyeframe', eyehead: t.kind === 'eyehead', span4: t.kind === 'eyeframe' && t.span }" :data-testid="t.kind === 'eyeslot' ? 'outputs-eye-slot' : t.kind === 'eyecard' ? 'outputs-eye-card' : t.kind === 'eyeframe' ? 'outputs-eye-frame' : t.kind === 'eyehead' ? 'outputs-eye-heading' : 'outputs-cell'" :data-eye="t.kind === 'dpx' ? undefined : t.eye" :data-paired="t.paired ? 'true' : undefined" :data-role="t.eye">
      <!-- ADR-058: a slot (Overall, Left Eye, Right Eye) with no sequence: shown so a missing right eye is visible; not an error, never counted, never blocks Publish -->
      <h6 v-if="t.kind === 'eyehead' && t.head === 'allframes'" class="eyeheading d-flex align-items-center gap-3 flex-wrap" data-head="allframes">
        <span v-for="q in [t.left, t.right]" :key="q.key" class="d-inline-flex align-items-center gap-1 fw-normal small">{{ $t(`outputs.eye.${q.eye}`) }} {{ q.frames.length }}<SequenceFrames :tile="q" :neutral="incompleteList" /></span>
        <BButton variant="outline-light" size="sm" class="ms-auto" data-testid="outputs-view-frames" @click="picker = t.key"><i class="fa-solid fa-table-cells me-1"></i>{{ $t('outputs.eye.viewAllFrames') }}</BButton>
      </h6>
      <h6 v-else-if="t.kind === 'eyehead'" class="eyeheading d-flex align-items-center gap-2" :data-head="t.head" :data-group="t.group">{{ t.head === 'all' ? $t('outputs.eye.headAllEye', { eye: $t(`outputs.eye.${t.group}`), name: t.name }) : t.head === 'eye' ? $t(`outputs.eye.${t.group}`) : $t(t.head === 'video' ? 'outputs.eye.headVideo' : 'outputs.eye.headDpx') }}<span v-if="t.head === 'dpx' && t.pair" class="btn-group btn-group-sm ms-auto" role="group" :aria-label="$t('outputs.eye.show')"><button v-for="v in EYE_VIEWS" :key="v" type="button" class="btn py-0" :class="eyeView === v ? 'btn-secondary' : 'btn-outline-secondary'" :aria-pressed="eyeView === v ? 'true' : 'false'" data-testid="outputs-eye-view" :data-view="v" @click="eyeView = v">{{ $t(v === 'both' ? 'outputs.eye.both' : `outputs.eye.${v}`) }}</button></span></h6>
      <div v-else-if="t.kind === 'eyeframe'" class="eyecardbody"><div class="eyestrip" data-testid="outputs-eye-frame-strip"><template v-if="t.slot"><div v-for="i in eyeIdxs(t.slot)" :key="i" class="eyeph filled" data-testid="outputs-eye-frame-picture" data-state="filled" :title="`${t.slot.name || t.slot.file.filename} · ${$t('outputs.eye.frameN', { n: i + 1 })}`" @click="openAt(t.slot, i)"><img v-if="frameImg(t.slot, t.slot.frames[i])" :src="frameImg(t.slot, t.slot.frames[i])" alt="" data-testid="outputs-eye-frame-img" :data-index="i" /><template v-else-if="i > 0"><SequenceThumb :tile="oneFrame(t.slot, i)" :base="base" :scope="scope" :volume-name="volumeName" :offline="offline" @state="(s) => (thumbState[`${t.slot.key}#${i}`] = s)" /><i v-if="!['ready', 'empty'].includes(thumbState[`${t.slot.key}#${i}`])" class="fa-solid fa-film"></i></template><template v-else><SequenceThumb :tile="t.slot" :quick="quickOf(t.slot)" :base="base" :scope="scope" :volume-name="volumeName" :offline="offline" @state="(s) => (thumbState[t.slot.key] = s)" @header="(h) => (thumbHeader[t.slot.key] = h)" /><i v-if="!['ready', 'empty'].includes(thumbState[t.slot.key])" class="fa-solid fa-film"></i></template><span class="eyeframeno small">{{ i + 1 }}</span></div></template><div v-else class="eyeph filled dashed" data-testid="outputs-eye-frame-picture" data-state="empty" :title="$t('outputs.eye.empty')"><i class="fa-solid fa-image"></i><span class="small">{{ $t('outputs.eye.empty') }}</span></div></div></div>
      <div v-else-if="t.kind === 'eyecard'" class="eyecardbody"><div class="head"><i class="fa-solid fa-film"></i><span class="headname">{{ $t(`outputs.eye.${t.eye}`) }}</span><span v-if="videoOfSlot(t)?.version" class="badge text-bg-info" data-testid="outputs-eye-version" :title="`output/${videoOfSlot(t).subfolder}/${videoOfSlot(t).filename}`">{{ videoOfSlot(t).version }}</span><span class="small text-body-secondary">{{ $t('outputs.dpx.badge', { n: t.slot.frames.length }) }}</span></div><button v-if="videoOfSlot(t)" type="button" class="eyeph filled video" data-testid="outputs-eye-video" :disabled="offline" :title="videoOfSlot(t).filename" @click="openSlotVideo(t)"><LazyMedia kind="video" :src="viewUrl(base, videoOfSlot(t))" :poster="posterOf(videoOfSlot(t))" :bytes="videoOfSlot(t).bytes" /></button><div v-else-if="!emptyOfSlot(t) && t.slot.kind === 'dpx' && t.slot.frames.length" class="eyeph filled" data-testid="outputs-eye-still" :title="$t('outputs.eye.noVideo')" @click="openAt(t.slot, 0)"><img v-if="frameImg(t.slot, t.slot.frames[0])" :src="frameImg(t.slot, t.slot.frames[0])" alt="" /><SequenceThumb v-else :tile="oneFrame(t.slot, 0)" :quick="quickOf(oneFrame(t.slot, 0))" :base="base" :scope="scope" :volume-name="volumeName" :offline="offline" /><span class="stilltag">{{ $t('outputs.eye.noVideo') }}</span></div><div v-else class="eyeph" data-testid="outputs-eye-novideo" :title="emptyOfSlot(t)?.filename"><i class="fa-solid fa-film"></i><span class="small">{{ $t(emptyOfSlot(t) ? 'outputs.eye.emptyFile' : 'outputs.eye.noVideo') }}</span></div></div>
      <div v-else-if="t.kind === 'eyeslot'" data-testid="outputs-eye-empty"><div class="head"><i class="fa-solid fa-film"></i><span class="headname">{{ $t(`outputs.eye.${t.eye}`) }}</span><span v-if="!videoOfSlot(t) && !emptyOfSlot(t)" class="small text-body-secondary" :title="t.stem">{{ $t('outputs.eye.empty') }}</span></div><button v-if="videoOfSlot(t)" type="button" class="eyeph filled video" data-testid="outputs-eye-video" :disabled="offline" :title="videoOfSlot(t).filename" @click="openSlotVideo(t)"><LazyMedia kind="video" :src="viewUrl(base, videoOfSlot(t))" :poster="posterOf(videoOfSlot(t))" :bytes="videoOfSlot(t).bytes" /></button><div v-else class="eyeph" data-testid="outputs-eye-placeholder" :title="emptyOfSlot(t)?.filename"><i class="fa-solid fa-image"></i><span class="small">{{ $t(emptyOfSlot(t) ? 'outputs.eye.emptyFile' : 'outputs.eye.empty') }}</span></div></div>
      <div v-else-if="isGroup(t)" class="group" data-testid="outputs-group" :data-kind="t.kind" :data-cat="t.cat || 'temp'" :data-count="t.count" :data-expanded="groupExpanded(t) ? 'true' : 'false'">
        <div class="head" data-testid="outputs-group-head">
          <i class="fa-solid" :class="groupIcon(t)"></i>
          <span class="headname" :title="groupLabel(t)" data-testid="outputs-group-label">{{ groupLabel(t) }}</span>
          <BButton variant="outline-light" size="sm" class="headbtn" :aria-expanded="groupExpanded(t) ? 'true' : 'false'" data-testid="outputs-group-toggle" @click="toggleGroup(t)"><i class="fa-solid me-1" :class="groupOpen(t) ? 'fa-chevron-up' : 'fa-chevron-down'"></i>{{ groupOpen(t) ? $t('outputs.dpx.collapse') : $t('outputs.dpx.expand') }}</BButton>
        </div>
        <!-- collapsed, with previews: one full ROW of tiles (Main first, then the rest in order; the last slot is '+N more' = Expand when there are more than a row), each opening the viewer; the first frames are captured lazily, only for the visible tiles -->
        <template v-if="!groupExpanded(t) && !offline && hasPreview(t) && t.main">
        <div class="gstrip" data-testid="outputs-group-preview" :data-shown="stripFiles(t).length" :data-more="moreCount(t)" :style="{ gridTemplateColumns: `repeat(${galleryCols}, minmax(0, 1fr))` }">
          <button v-for="f in stripFiles(t)" :key="`${f.subfolder}/${f.filename}`" type="button" class="tile" :title="f.filename" data-testid="outputs-group-tile" @click="openFile(f)">
            <LazyMedia :kind="t.cat" :src="viewUrl(base, f, t.cat === 'image' ? { thumb: true } : undefined)" :poster="posterOf(f)" :bytes="f.bytes" :alt="f.filename" />
            <span class="cap" :title="f.filename" :data-testid="f === t.main ? 'outputs-group-main-name' : undefined">{{ f === t.main ? `${$t('outputs.group.main')}: ` : '' }}{{ shortName(f.filename) }}</span>
          </button>
          <button v-if="moreCount(t) > 0" type="button" class="tile moretile" data-testid="outputs-group-more-tile" @click="toggleGroup(t)">{{ $t('outputs.group.moreTile', { n: moreCount(t) }) }}</button>
        </div>
        <span v-if="t.versions && t.versions[0] !== t.versions[1]" class="cap" data-testid="outputs-group-versions">{{ $t('outputs.group.versionRange', { a: String(t.versions[0]).padStart(3, '0'), b: String(t.versions[1]).padStart(3, '0') }) }}</span>
        </template>
        <div v-else-if="!groupExpanded(t)" class="tile grouptile" data-testid="outputs-group-preview" @click="toggleGroup(t)">
          <LazyMedia v-if="!offline && hasPreview(t) && t.main" :kind="t.cat" :src="viewUrl(base, t.main, t.cat === 'image' ? { thumb: true } : undefined)" :poster="posterOf(t.main)" :bytes="t.main.bytes" :alt="t.main.filename" />
          <span v-else class="thumb d-flex align-items-center justify-content-center text-body-secondary" data-testid="outputs-group-icon"><i class="fa-solid fs-3" :class="groupIcon(t)"></i></span>
          <span v-if="t.main" class="cap" :title="t.main.filename" data-testid="outputs-group-main-name">{{ $t('outputs.group.main') }}: {{ shortName(t.main.filename) }}</span>
          <span v-if="t.versions && t.versions[0] !== t.versions[1]" class="cap" data-testid="outputs-group-versions">{{ $t('outputs.group.versionRange', { a: String(t.versions[0]).padStart(3, '0'), b: String(t.versions[1]).padStart(3, '0') }) }}</span>
        </div>
        <div v-if="groupExpanded(t)" class="grouprows" data-testid="outputs-group-rows" :data-shown="shownFiles(t).length">
          <div class="small text-body-secondary mb-1" data-testid="outputs-group-shown">{{ $t('outputs.group.shown', { shown: shownFiles(t).length, total: t.files.length }) }}</div>
          <div class="rowlist" :class="{ media: hasPreview(t) }">
            <button v-for="f in shownFiles(t)" :key="`${f.subfolder}/${f.filename}`" type="button" class="grow" data-testid="outputs-group-row" :data-main="f === t.main ? 'true' : undefined" :disabled="offline" :title="f.filename" @click="openFile(f)">
              <LazyMedia v-if="hasPreview(t) && !offline" :kind="f.kind" :src="viewUrl(base, f, f.kind === 'image' ? { thumb: true } : undefined)" :poster="posterOf(f)" :bytes="f.bytes" :alt="f.filename" />
              <span class="gname" :title="f.filename">{{ shortName(f.filename) }}</span>
              <span v-if="f === t.main" class="badge text-bg-primary" data-testid="outputs-group-main">{{ $t('outputs.group.main') }}</span>
              <span v-if="f.bytes != null" class="text-body-secondary">{{ sizeText(f.bytes) }}</span>
            </button>
          </div>
          <PageSentinel :more="shownFiles(t).length < t.files.length" :shown="shownFiles(t).length" @more="groupMore(t)" />
          <div v-if="shownFiles(t).length < t.files.length" class="d-flex gap-2 mt-2">
            <BButton v-if="!HAS_IO" variant="outline-light" size="sm" data-testid="outputs-group-more" @click="groupMore(t)">{{ $t('outputs.dpx.showMore') }}</BButton>
            <BButton variant="outline-light" size="sm" data-testid="outputs-group-all" @click="groupShowAll(t)">{{ $t('outputs.group.showAll') }}</BButton>
          </div>
        </div>
      </div>
      <template v-else-if="!t.paired">
      <div v-if="t.kind === 'dpx' && t.frames.length > 1" class="head" data-testid="outputs-seq-head">
        <i class="fa-solid fa-film"></i>
        <span class="headname" :title="t.name || t.file.filename" data-testid="outputs-seq-name">{{ shortName(t.name || t.file.filename) }}</span>
        <span v-if="t.eye" class="badge text-bg-info" data-testid="outputs-eye-role" :data-eye="t.eye">{{ $t(`outputs.eye.${t.eye}`) }}</span>
        <span class="badge text-bg-secondary headcount" data-testid="outputs-seq-headcount">{{ t.frames.length }}</span>
        <span v-if="isExpanded(t)" class="small text-body-secondary" data-testid="outputs-seq-preview-count">{{ $t('outputs.dpx.framePreviews', { n: previewCount(t), total: t.frames.length }) }}</span>
        <span v-if="inJob(srcOf(t))" class="small text-info" data-testid="outputs-seq-job-progress">{{ $t('outputs.frames.progress', { done: jobDone(), total: fpState.job.total || t.frames.length }) }}</span>
        <span v-if="isExpanded(t) && fpState.error" class="small text-warning" data-testid="outputs-seq-job-error">{{ fpState.error }}</span>
        <BButton v-if="isExpanded(t) && !inJob(srcOf(t))" variant="outline-light" size="sm" class="headbtn" :disabled="!canJob || jobRunning()" :title="jobReason" data-testid="outputs-seq-load-frames" @click="loadFrames(t)"><i class="fa-solid fa-images me-1"></i>{{ $t('outputs.frames.load') }}</BButton>
        <BButton v-if="inJob(srcOf(t))" variant="outline-warning" size="sm" class="headbtn" data-testid="outputs-seq-stop-frames" @click="stopJob()"><i class="fa-solid fa-stop me-1"></i>{{ $t('outputs.frames.stop') }}</BButton>
        <BButton variant="outline-light" size="sm" class="headbtn" :aria-expanded="isExpanded(t) ? 'true' : 'false'" data-testid="outputs-seq-toggle" @click="toggleSeq(t)"><i class="fa-solid me-1" :class="isExpanded(t) ? 'fa-chevron-up' : 'fa-chevron-down'"></i>{{ isExpanded(t) ? $t('outputs.dpx.collapse') : $t('outputs.dpx.expand') }}</BButton>
      </div>
      <button type="button" class="tile" data-testid="outputs-tile" :disabled="offline" :data-offline="offline ? 'true' : undefined" :data-kind="t.kind" :data-type="t.file.type" :data-frames="t.frames ? t.frames.length : undefined" :title="t.name || t.file.filename" @click="open(t)">
        <span v-if="offline && t.kind !== 'dpx'" class="thumb d-flex align-items-center justify-content-center text-body-secondary" data-testid="outputs-offline-thumb"><i class="fa-solid fs-3" :class="{ image: 'fa-image', video: 'fa-film', audio: 'fa-music' }[t.kind] || 'fa-file'"></i></span>
        <LazyMedia v-else-if="t.kind === 'image'" kind="image" :src="viewUrl(base, t.file, { thumb: true })" :bytes="t.file.bytes" :alt="t.file.filename" />
        <LazyMedia v-else-if="t.kind === 'video'" kind="video" :src="viewUrl(base, t.file)" :poster="posterOf(t.file)" :bytes="t.file.bytes" />
        <span v-else-if="t.kind === 'dpx'" class="thumb d-flex flex-column align-items-center justify-content-center text-body-secondary position-relative" data-testid="outputs-dpx-placeholder"><SequenceThumb :tile="t" :quick="quickOf(t)" :base="base" :scope="scope" :volume-name="volumeName" :offline="offline" @state="(s) => (thumbState[t.key] = s)" @header="(h) => (thumbHeader[t.key] = h)" /><i v-if="!['ready', 'empty'].includes(thumbState[t.key])" class="fa-solid fa-film fs-3"></i><span class="small mt-1 dpxbadge" :class="{ over: thumbState[t.key] === 'ready' }" data-testid="outputs-dpx-badge">{{ t.frames.length > 1 ? $t('outputs.dpx.badge', { n: t.frames.length }) : 'DPX' }}</span><span v-if="problemCounts[t.key]" class="small text-warning" data-testid="outputs-dpx-problems">{{ $t('outputs.dpx.problemsOf', { n: problemCounts[t.key], total: t.frames.length }) }}</span><span v-if="proxyOf(t) || reviewOf(t)" class="rbadges"><span v-if="reviewOf(t)" class="badge text-bg-success" data-testid="outputs-dpx-review" :data-version="reviewOf(t).version">{{ $t('outputs.render.badgeReview', { v: String(reviewOf(t).version).padStart(3, '0') }) }}</span><ApproveControl v-if="reviewOf(t)" :shot="reviewOf(t).shot" :version="reviewOf(t).version" /><span v-if="proxyOf(t)" class="badge" :class="proxyOf(t).exists_local ? 'text-bg-success' : 'text-bg-info'" data-testid="outputs-dpx-rendered" :data-where="proxyOf(t).exists_local ? 'local' : 'remote'" :title="proxyOf(t).exists_local ? $t('outputs.render.badgeLocalTitle') : $t('outputs.render.badgeRemoteTitle')">{{ proxyOf(t).exists_local ? $t('outputs.render.badgeLocal') : $t('outputs.render.badgeRemote') }}</span><span v-if="proxyOf(t)?.partial" class="badge text-bg-warning" data-testid="outputs-dpx-partial">{{ $t('outputs.render.badgePartial') }}</span></span></span>
        <span v-else class="thumb d-flex align-items-center justify-content-center text-body-secondary"><i class="fa-solid fs-3" :class="t.kind === 'audio' ? 'fa-music' : 'fa-file'"></i></span>
        <span class="cap" :title="t.name || t.file.filename" data-testid="outputs-tile-name">{{ shortName(t.name || t.file.filename) }}</span>
        <SequenceColour v-if="t.kind === 'dpx'" :tile="t" :base="base" :offline="offline" :header="thumbHeader[t.key] || null" />
        <SequenceFrames v-if="t.kind === 'dpx'" :tile="t" :neutral="incompleteList" />
        <span v-if="t.file.type === 'temp'" class="badge text-bg-secondary tag">{{ $t('outputs.type.temp') }}</span>
      </button>
      <!-- beside the sequence's first-frame tile: the MAIN VIDEO of the videos group (the one it marks Main), first-frame thumbnail in its own ratio, a click opens the modal player; none when the group has no main video -->
      <div v-if="t.kind === 'dpx' && t.frames.length > 1 && ((mainVideos.get(t.key) && !t.eye) || showDataHere(t))" class="seqside" data-testid="outputs-seq-side">
      <button v-if="mainVideos.get(t.key) && !t.eye" type="button" class="tile mainvideo" :disabled="offline" :title="mainVideos.get(t.key).filename" data-testid="outputs-main-video" @click="openFile(mainVideos.get(t.key))">
        <LazyMedia kind="video" fit="height" :src="viewUrl(base, mainVideos.get(t.key))" :poster="posterOf(mainVideos.get(t.key))" :bytes="mainVideos.get(t.key).bytes" />
        <span class="cap fw-semibold" data-testid="outputs-main-video-label">{{ $t('outputs.video.mainVideo') }}</span>
        <span class="cap" :title="mainVideos.get(t.key).filename" data-testid="outputs-main-video-name">{{ shortName(mainVideos.get(t.key).filename) }}</span>
      </button>
      <!-- the run's data files (usually one json) are ONE tile right of the Main Video tile (or of the sequence tile), as tall as they are, not a group: the whole tile is the click target (Enter and Space too) and opens a popup with the file's text -->
      <button v-if="showDataHere(t)" type="button" class="tile datatile" :title="dataLabel" data-testid="outputs-data-button" @click="dataOpen = true">
        <span class="thumb dthumb d-flex align-items-center justify-content-center text-body-secondary" data-testid="outputs-data-icon"><i class="fa-solid fa-file fs-1"></i></span>
        <span class="cap fw-semibold" data-testid="outputs-data-label">{{ dataLabel }}</span>
      </button>
      </div>
      <SequenceStrip v-if="t.kind === 'dpx' && t.frames.length > 1 && isExpanded(t) && stripItems(t).length" class="seqstrip" :rows="isExpanded(t) ? 1 : 2" :total="t.frames.length" :items="stripItems(t)" :disabled="offline" @open="(i) => openAt(t, i)" @more="toggleSeq(t)" />
      <template v-if="t.kind === 'dpx' && t.frames.length > 1">
        <div v-if="isExpanded(t)" class="frames" data-testid="outputs-seq-frames" :data-shown="shownFrames(t).length">
          <div class="small text-body-secondary mb-1" data-testid="outputs-seq-frames-count">{{ $t('outputs.dpx.framesShown', { shown: shownFrames(t).length, total: t.frames.length }) }}</div>
          <div class="framelist">
            <button v-for="(f, i) in shownFrames(t)" :key="f.filename" type="button" class="frame" :class="{ hasprev: !!frameImg(t, f) }" data-testid="outputs-seq-frame" :disabled="offline" :title="f.filename" @click="openAt(t, i)"><CachedImg v-if="frameImg(t, f)" :src="frameImg(t, f)" alt="" class="fthumb" loading="lazy" decoding="async" data-testid="outputs-seq-frame-thumb" /><span class="frameline"><span>{{ frameNo(f) }}</span><i v-if="frameFailed(t, f)" class="fa-solid fa-triangle-exclamation text-warning" :title="frameFailed(t, f)" data-testid="outputs-seq-frame-warn"></i><span v-if="f.bytes != null" class="text-body-secondary">{{ sizeText(f.bytes) }}</span></span></button>
          </div>
          <PageSentinel :more="shownFrames(t).length < t.frames.length" :shown="shownFrames(t).length" @more="showMore(t)" />
          <div v-if="shownFrames(t).length < t.frames.length" class="d-flex gap-2 mt-2">
            <BButton v-if="!HAS_IO" variant="outline-light" size="sm" data-testid="outputs-seq-more" @click="showMore(t)">{{ $t('outputs.dpx.showMore') }}</BButton>
            <BButton variant="outline-light" size="sm" data-testid="outputs-seq-all" @click="showAll(t)">{{ $t('outputs.group.showAll') }}</BButton>
          </div>
        </div>
      </template>
      </template>
      </div>
    </div>
    <!-- Incomplete sequences (short of the EDL's cut, utils/incomplete.js) are hidden unless Show Incomplete is on; then they sit here, in their own collapsed group at the bottom of the run. Display only. -->
    <div v-if="hideIncomplete && incompleteTiles.length && groupView.showIncomplete" class="group mt-3" data-testid="outputs-incomplete-group" :data-count="incompleteTiles.length" :data-expanded="incOpen ? 'true' : 'false'">
      <div class="head" data-testid="outputs-incomplete-head">
        <i class="fa-solid fa-triangle-exclamation"></i>
        <span class="headname" data-testid="outputs-incomplete-label">{{ $t('outputs.incomplete.group', { n: incompleteTiles.length }) }}</span>
        <BButton variant="outline-light" size="sm" class="headbtn" :aria-expanded="incOpen ? 'true' : 'false'" data-testid="outputs-incomplete-toggle" @click="incOpen = !incOpen"><i class="fa-solid me-1" :class="incOpen ? 'fa-chevron-up' : 'fa-chevron-down'"></i>{{ incOpen ? $t('outputs.dpx.collapse') : $t('outputs.dpx.expand') }}</BButton>
      </div>
      <OutputsGallery v-if="incOpen" :files="incompleteFiles" :base="base" :scope="scope" :volume-name="volumeName" :offline="offline" :pod-id="podId" :pod-running="podRunning" hide-zip incomplete-list />
    </div>
    <Teleport to="body">
      <div v-if="picked" class="picker-overlay" data-testid="frame-picker" @click.self="picker = ''">
        <div class="picker-card" role="dialog" aria-modal="true" :aria-label="$t('outputs.eye.viewAllFrames')">
          <div class="d-flex align-items-center gap-2 mb-2 flex-wrap">
            <strong data-testid="frame-picker-title">{{ shortName(picked.left.name || picked.left.file.filename) }}</strong>
            <span class="small text-body-secondary" data-testid="frame-picker-count">{{ $t('outputs.dpx.framesShown', { shown: shownFrames(pairTile(picked)).length, total: picked.rows.length }) }}</span>
            <BButton variant="outline-light" size="sm" class="ms-auto" :disabled="!canJob || jobRunning()" :title="jobReason" data-testid="frame-picker-load" @click="loadAllFrames([picked.left, picked.right])"><i class="fa-solid fa-images me-1"></i>{{ $t('outputs.frames.load') }}</BButton>
            <button type="button" class="btn-close btn-close-white" :aria-label="$t('pod.close')" data-testid="frame-picker-close" @click="picker = ''"></button>
          </div>
          <div class="picker-body">
            <div class="framelist">
              <div v-for="(r, i) in shownFrames(pairTile(picked))" :key="r.no" class="frame pairframe" data-testid="outputs-pair-frame" :data-no="r.no">
                <CachedImg v-if="r.left && frameImg(picked.left, r.left.file)" :src="frameImg(picked.left, r.left.file)" alt="" class="fthumb" loading="lazy" decoding="async" />
                <span class="frameline"><span>{{ r.no }}</span><span v-if="(r.left || r.right).file.bytes != null" class="text-body-secondary">{{ sizeText((r.left || r.right).file.bytes) }}</span></span>
                <span class="btn-group btn-group-sm pairbtns">
                  <button type="button" class="btn btn-outline-secondary py-0" :disabled="offline || !r.left" :title="$t('outputs.eye.left')" data-testid="outputs-pair-left" @click="openAt(picked.left, r.left.i)">{{ $t('outputs.eye.shortLeft') }}</button>
                  <button type="button" class="btn btn-outline-secondary py-0" :disabled="offline || !r.right" :title="$t('outputs.eye.right')" data-testid="outputs-pair-right" @click="openAt(picked.right, r.right.i)">{{ $t('outputs.eye.shortRight') }}</button>
                  <button type="button" class="btn btn-outline-secondary py-0" :disabled="offline" data-testid="outputs-pair-both" @click="openPair(picked, i)">{{ $t('outputs.eye.both') }}</button>
                </span>
              </div>
            </div>
            <PageSentinel :more="shownFrames(pairTile(picked)).length < picked.rows.length" :shown="shownFrames(pairTile(picked)).length" @more="showMore(pairTile(picked))" />
            <div v-if="shownFrames(pairTile(picked)).length < picked.rows.length" class="d-flex gap-2 mt-2">
              <BButton v-if="!HAS_IO" variant="outline-light" size="sm" @click="showMore(pairTile(picked))">{{ $t('outputs.dpx.showMore') }}</BButton>
              <BButton variant="outline-light" size="sm" data-testid="outputs-pair-all" @click="showAll(pairTile(picked))">{{ $t('outputs.group.showAll') }}</BButton>
            </div>
          </div>
        </div>
      </div>
    </Teleport>
    <EyePairModal v-if="eyePair" :rows="eyePair.rows" :start="eyePair.start" :base="base" @close="eyePair = null" />
    <DataFileModal :files="dataOpen ? dataFiles : []" :base="base" @close="dataOpen = false" />
    <OutputViewerModal :file="viewable[current] || null" :base="base" :index="current ?? 0" :count="viewable.length" @close="current = null" @step="(d) => (current = Math.min(viewable.length - 1, Math.max(0, current + d)))" />
    <DpxViewerModal :frames="dpx ? dpx.frames : []" :base="base" :proxy="dpx ? proxyOf(dpx) : null" :review="dpx ? reviewOf(dpx) : null" :start-review="dpxReview" :start-index="dpxStart" :sequence="dpx ? sequenceItem(dpx) : null" :pod-id="podId" @close="dpx = null" @problems="(n) => n && dpx && (problemCounts[dpx.key] = n)" />
  </div>
</template>

<script setup>
/**
 * OutputsGallery: the files a run produced (OutputFile: filename, subfolder, type output|temp, kind image|video|audio|other) as a grid of thumbnails read from the pod's ComfyUI /view.
 * Reusable: it only needs the pod's web address (`base`) and the list; a click opens the viewer (large, Previous/Next, Open, Download). A DPX sequence is one tile (frame count) opening the DPX quick-look viewer.
 */
import { computed, inject, onBeforeUnmount, reactive, ref, watch, watchEffect } from 'vue'
import { ensureMatch, expectedFramesOf } from '../utils/edlexpect'
import { incompleteOf, tileName } from '../utils/incomplete'
import { viewUrl, galleryTiles, sizeText, isDpx } from '../utils/outputs'
import { isExpanded, toggleSeq, setAll, shownFrames, showMore, showAll, groupView, groupExpanded, toggleGroup, shownFiles, groupMore, groupShowAll, setShowTemp, HAS_IO } from '../utils/dpxcollapse'
import { isTemp, groupTiles, tempGroup, shortName, dataFilesOf } from '../utils/videogroups'
import { withEyeSlots, eyeRoleOf, slotStemOf } from '../utils/eyeroles'
import { layoutVideo, reviewSlotVideo, namesAnotherSlot, layoutEmpty, placeOf } from '../utils/outputlayouts'
import { eyeView, EYE_VIEWS } from '../utils/eyeview'
import CachedImg from './CachedImg.vue'
import { availableFrames } from '../utils/framepreviews'
import { previewed } from '../utils/filmstrip'
import { fpState, startJob, stopJob, queueListing, previewUrl, thumbUrl, posterUrl, jpgName, inJob, jobRunning, jobDone, failedOf, failReason } from '../utils/framejob'
import { previewBus } from '../utils/thumbsBus'
import LazyMedia from './LazyMedia.vue'
import PageSentinel from './PageSentinel.vue'
import SequenceStrip from './SequenceStrip.vue'
import { core } from '../api/bridge'
import { errorText } from '../stores/toast'
import { t } from '../i18n'
import OutputViewerModal from './OutputViewerModal.vue'
import DataFileModal from './DataFileModal.vue'
import DpxViewerModal from './DpxViewerModal.vue'
import SequenceThumb from './SequenceThumb.vue'
import SequenceColour from './SequenceColour.vue'
import SequenceFrames from './SequenceFrames.vue'
import EyePairModal from './EyePairModal.vue'
import ApproveControl from './ApproveControl.vue'
import { useRendersStore } from '../stores/renders'
import { sequenceItem } from '../utils/renders'

const props = defineProps({ /** show Save To ComfyUI-Shared; the parent copies the files given by the `save` event */ savable: Boolean, /** an Output Folder is set: the button says so */ saveOutput: Boolean, podRunning: { type: Boolean, default: false }, files: { type: Array, default: () => [] }, totalFiles: { type: Number, default: 0 }, base: { type: String, default: '' }, zipName: { type: String, default: 'outputs.zip' }, hideZip: { type: Boolean, default: false }, hideIncomplete: { type: Boolean, default: false }, incompleteList: { type: Boolean, default: false }, scope: { type: String, default: '' }, volumeName: { type: String, default: '' }, offline: { type: Boolean, default: false }, podId: { type: String, default: '' }, stereo: { type: Boolean, default: true } })   // offline: no pod serves the files (a saved run): tiles list the names, nothing opens
defineEmits(['save'])
const canZip = !!core?.files?.downloadZip
const renders = useRendersStore()
/** The rendered movie of a DPX sequence tile (docs/ADR-048), from the store's one batched list: on this PC, else ready on the volume, else none. */
const proxyOf = (t) => { const it = sequenceItem(t); const p = it && renders.proxyFor(it); return p && (p.exists_local || (p.exists_remote && p.remote_ready !== false)) ? p : null }
const zipping = ref(false), zipNote = ref('')
/** All of this list in one zip: a Save As dialog, then the main process streams the files from the pod into it (the app only). */
async function zip() {
  zipping.value = true; zipNote.value = ''
  try {
    const r = await core.files.downloadZip(displayFiles.value.map((f) => ({ url: viewUrl(props.base, f, { web: true }), name: [f.subfolder, f.filename].filter(Boolean).join('/') })), props.zipName)
    if (!r.canceled) zipNote.value = t('outputs.zipDone', { n: r.files })
  } catch (e) { zipNote.value = errorText(e) } finally { zipping.value = false }
}
/** The tiles: a DPX sequence is one tile (the browser cannot decode DPX; DpxViewerModal does, frame by frame). The other viewer steps through the files that are not DPX. */
const tempFiles = computed(() => props.files.filter(isTemp))
const realFiles = computed(() => props.files.filter((f) => !isTemp(f)))
/** ComfyUI's temp previews are hidden unless Show Temp Files is on: not counted, not listed, never probed, no preview made. Display only, nothing is deleted. */
/** Incomplete sequences (utils/incomplete.js): short of the EDL's cut by the union of the frames over every run listed (injected by the window). Only with `hideIncomplete`; they leave the grid (and the counts) and, when Show Incomplete is on, are listed in their own group below. */
const unions = inject('frameUnions', null)
const incOpen = ref(false)
const seqTiles = computed(() => galleryTiles(realFiles.value).filter((t) => t.kind === 'dpx'))
watchEffect(() => { if (props.hideIncomplete) for (const t of seqTiles.value) ensureMatch(tileName(t)) })
const incompleteTiles = computed(() => (props.hideIncomplete ? seqTiles.value.filter((t) => incompleteOf(t, unions?.value, expectedFramesOf(tileName(t)))) : []))
const incompleteKeys = computed(() => new Set(incompleteTiles.value.map((t) => t.key)))
const incompleteFiles = computed(() => incompleteTiles.value.flatMap((t) => t.frames))
const incompleteSet = computed(() => new Set(incompleteFiles.value))
const displayFiles = computed(() => (incompleteSet.value.size ? (groupView.showTemp ? props.files : realFiles.value).filter((f) => !incompleteSet.value.has(f)) : groupView.showTemp ? props.files : realFiles.value))
const tempCount = computed(() => tempFiles.value.length)
const shownCount = computed(() => displayFiles.value.length)
const totalShown = computed(() => Math.max(shownCount.value, (props.totalFiles || 0) - (groupView.showTemp ? 0 : tempCount.value)))
/** Within a folder the files of one type are ONE group (Videos with a Main video, Images, Audio, Data, Other), each expandable; the shown temp files are their own last group. DPX sequences stay sequences. */
// The frame previews that exist in the app's cache for each EXPANDED sequence (never generated here): one batched cache read per sequence, redone when a preview is made.
const framePrev = reactive({}), prevMark = {}
async function ensurePrev(t) {
  const mark = String(previewBus.cacheVer)
  if (prevMark[t.key] === mark) return
  prevMark[t.key] = mark
  framePrev[t.key] = await availableFrames(props.scope || props.base, t.frames)
}
// Frame previews are a pod job (utils/framejob.js, libs/core/src/framepreviews.ts): one small JPEG per frame, made where the files are. The rows read those JPEGs through /view and count them from one listing.
const srcOf = (t) => t.frames[0]?.subfolder || ''
const canJob = computed(() => !!props.podId && props.podRunning && !props.offline)
const jobReason = computed(() => (!props.podId ? t('outputs.frames.noPod') : !props.podRunning ? t('outputs.frames.podOff') : props.offline ? t('outputs.frames.offline') : ''))
const jpgNames = (t) => fpState.listing[srcOf(t)]?.names || null
const jpgThumbs = (t) => fpState.listing[srcOf(t)]?.thumbs || null
// The strip and the frame grid are 112 px wide: they load the 160 px THUMBNAIL (a few KB) when the pod has one, else the 320 px JPEG (about 30 KB); the cache's own entry (a decoded DPX) wins as before.
const frameImg = (t, f) => framePrev[t.key]?.get(f.filename) || (jpgNames(t)?.has(jpgName(f.filename)) ? (jpgThumbs(t)?.has(jpgName(f.filename)) ? thumbUrl(props.base, f) : previewUrl(props.base, f)) : '')
/** The first frame's JPEG (320 px) for the tile, shown at once instead of waiting for a click that reads a 50 MB DPX; the decoded preview still replaces it (and brings the colour chips). */
/** A video's first-frame poster when the pod has made it (listed under posters/ of its folder), else '' (the tile then captures the video's first frame in the page, utils/videothumb.js, or shows a film icon; no <video> lives in a tile, a click opens the modal viewer). */
const posterOf = (f) => (fpState.listing[f.subfolder || '']?.posters?.has(`${f.filename}.jpg`) ? posterUrl(props.base, f) : '')
// Frames 5, 10 and 15 are read from the files like frame 1 (a sparse read of that one DPX), so they need no pod.
const oneFrame = (slot, i) => ({ key: `${slot.key}#${i}`, kind: 'dpx', file: slot.frames[i], frames: [slot.frames[i]] })
const quickOf = (t) => (t.frames?.[0] && jpgNames(t)?.has(jpgName(t.frames[0].filename)) ? previewUrl(props.base, t.frames[0]) : '')
const previewCount = (t) => t.frames.reduce((n, f) => n + (frameImg(t, f) ? 1 : 0), 0)
const frameFailed = (t, f) => (failedOf(srcOf(t)).has(jpgName(f.filename)) ? failReason(srcOf(t), jpgName(f.filename)) : '')
const stemOf = (t) => (t.frames[0]?.filename || '').replace(/\.\d+\.dpx$/i, '')
function loadFrames(t) { startJob({ podId: props.podId, items: [{ src_dir: srcOf(t), frames: t.frames.length, stem: stemOf(t) }], skipExisting: true }) }
const isSeq = (t) => t.kind === 'dpx' && t.frames.length > 1
const tiles = computed(() => { const base = groupTiles(galleryTiles(realFiles.value).filter((t) => !(t.kind === 'dpx' && incompleteKeys.value.has(t.key)))); const ts = props.stereo ? withEyeSlots(base) : base; const tg = groupView.showTemp ? tempGroup(tempFiles.value) : null; return tg ? [...ts, tg] : ts })
// Every sequence row (collapsed or not) shows the frames that have a preview beside its first frame: the pod's JPEGs are listed in ONE batched call for all the sequences of this list (and for
// every gallery asking at the same moment, utils/framejob.js queueListing), the cache is read locally; nothing is fetched or generated here.
watchEffect(() => {
  const seqs = tiles.value.filter(isSeq)
  for (const t of seqs) ensurePrev(t)
  if (canJob.value) queueListing(props.podId, [...seqs.map(srcOf), ...new Set(realFiles.value.filter((f) => f.kind === 'video' && f.type !== 'temp' && f.subfolder).map((f) => f.subfolder))])   // the folders of videos too: which posters exist
})
/** The frames of a sequence that have a preview (the first frame is the tile beside the strip), for the strip to sample; reads fpState.listing and framePrev so it follows both. */
const stripItems = (t) => previewed(t.frames, (f) => frameImg(t, f)).map((p) => ({ index: p.index, no: frameNo(p.frame), name: p.frame.filename, src: p.src }))
const viewable = computed(() => displayFiles.value.filter((f) => !isDpx(f.filename)))
const isGroup = (t) => t.kind === 'fgroup' || t.kind === 'tempgroup'
// A stereo pair's videos play from the Video Outputs row, so its Videos group is not drawn again below (Lucas, 2026-12-07); only when a slot really shows one of them.
const slotVideoKeys = computed(() => new Set(tiles.value.some((t) => t.head === 'allframes') ? tiles.value.filter((t) => t.kind === 'eyecard' || t.kind === 'eyeslot').map((t) => videoOfSlot(t)).filter(Boolean).map((f) => `${f.subfolder}/${f.filename}`) : []))
const inSlots = (t) => isGroup(t) && t.cat === 'video' && t.files.some((f) => slotVideoKeys.value.has(`${f.subfolder}/${f.filename}`))
const groupCount = computed(() => tiles.value.filter((t) => isGroup(t) && !inSlots(t)).length)
/** The main video shown beside a sequence: the file the Videos group marks Main. With one such group it is that one; with several, the group whose folder shares the most path segments with the sequence's folder
 *  (none when nothing is shared); a sequence with no main video beside it shows nothing. A Map: sequence tile key -> file. Its picture is the same address as the group's tile, so the capture is shared. */
/** The video of one slot (ADR-058): a video file whose name carries the slot's role and the element's stem (same folder first); the Left Eye falls back to the main video beside its sequence. */
const slotFiles = (t) => { const stem = slotStemOf(t.slot ? (t.slot.name || t.slot.file.filename) : t.stem); return realFiles.value.filter((f) => f.kind === 'video' && eyeRoleOf(f.filename) === t.eye && slotStemOf(f.filename) === stem) }
/** The slot's .mp4 was written empty (0 bytes) and nothing else plays: the slot says so instead of drawing a blank tile (the .mov beside it is ProRes). */
const emptyOfSlot = (t) => { const v = slotFiles(t); if (v.some((f) => f.bytes !== 0 && /\.mp4$/i.test(f.filename))) return null; return v.find((f) => f.bytes === 0 && /\.mp4$/i.test(f.filename)) || layoutEmpty(realFiles.value, t.sub, t.eye) }
const videoOfSlot = (t) => {
  if (emptyOfSlot(t)) return null
  const vids = slotFiles(t).filter((f) => f.bytes !== 0)
  const here = vids.filter((f) => (f.subfolder || '') === (t.sub || ''))
  const pool = here.length ? here : vids
  const own = pool.find((f) => /\.mp4$/i.test(f.filename)) || pool[0]
  if (own) return own
  // the frames' own review video under output/deliver/<shot>/v###/, matched by clip name
  const item = t.slot?.kind === 'dpx' && (t.eye === 'left' || t.eye === 'right') ? sequenceItem(t.slot) : null
  const review = item && reviewSlotVideo(renders.ownReviews(item))
  if (review) return review
  if (t.eye === 'sbs') {   // the side-by-side review copy made from the two eyes' frames
    const left = tiles.value.find((x) => x.kind === 'dpx' && x.eye === 'left' && placeOf(x.file.subfolder)?.element === t.sub), li = left && sequenceItem(left)
    const made = li?.bare && reviewSlotVideo(renders.ownReviews({ dir: li.dir, name: li.name.replace(/_LEFT$/, '_SBS') }))
    if (made) return made
  }
  const inLayout = layoutVideo(realFiles.value, t.sub, t.eye)   // an element's own folders (utils/outputlayouts.js): `proxy` holds videos whose names do not match the sequence's
  if (inLayout) return inLayout
  const main = t.eye === 'overall' && t.mainKey ? mainVideos.value.get(t.mainKey) : null
  if (main && main.bytes !== 0 && !namesAnotherSlot(main.filename)) return main
  // The Left Eye with no video of its own plays the sequence's rendered proxy (output/.proxies/<dir>/<name>.mp4, ADR-048): Lucas, 2026-11-25: 'i don't see videos'.
  if (t.eye === 'left' && t.slot && t.slot.kind === 'dpx') {
    const it = sequenceItem(t.slot), p = it && proxyOf(t.slot)
    if (p && p.exists_remote && p.remote_ready !== false) return { filename: `${it.name}${p.width ? `_${p.width}` : ''}.mp4`, subfolder: `.proxies${it.dir ? `/${it.dir}` : ''}`, type: 'output', kind: 'video', proxyOf: t.slot }
  }
  return null
}
/** A slot's video was clicked: a rendered proxy opens the DPX viewer (it plays the proxy movie), any other file opens the video viewer. */
const openSlotVideo = (t) => { const v = videoOfSlot(t); if (v?.proxyOf) openAt(v.proxyOf, 0); else openFile(v) }
const mainVideos = computed(() => {
  const groups = tiles.value.filter((g) => g.kind === 'fgroup' && g.cat === 'video' && g.main), out = new Map()
  const shared = (a = '', b = '') => { const x = a.split('/'), y = b.split('/'); let n = 0; while (n < x.length && n < y.length && x[n] && x[n] === y[n]) n++; return n }
  for (const t of tiles.value) {
    if (t.kind !== 'dpx' || t.frames.length < 2 || !groups.length) continue
    if (groups.length === 1) { out.set(t.key, groups[0].main); continue }
    let best = null, score = 0
    for (const g of groups) { const s = shared(g.main.subfolder, t.file.subfolder); if (s > score) { best = g; score = s } }
    if (best) out.set(t.key, best.main)
  }
  return out
})
const groupOpenCount = computed(() => tiles.value.filter((t) => isGroup(t) && !inSlots(t) && groupExpanded(t)).length)
const groupOpen = groupExpanded
/** A group whose rows carry a preview (one lazy thumbnail or player each, under the player cap): Videos and Images. */
/** How many tiles fit in one row of the grid (9.5rem tiles, 0.5rem gap), from the gallery's own width (a ResizeObserver): a collapsed group shows one full row, the last slot being '+N more' when there are more. */
const galleryEl = ref(null), galleryCols = ref(6)
let ro = null
function measureCols() {
  const el = galleryEl.value
  if (!el || !el.clientWidth) return
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
  galleryCols.value = Math.max(2, Math.floor((el.clientWidth + 0.5 * rem) / (10 * rem)))
}
watch(galleryEl, (el) => { ro?.disconnect(); ro = null; if (el) { measureCols(); if (typeof ResizeObserver !== 'undefined') { ro = new ResizeObserver(measureCols); ro.observe(el) } } }, { flush: 'post' })
onBeforeUnmount(() => ro?.disconnect())
const stripFiles = (t) => (t.files.length > galleryCols.value ? t.files.slice(0, galleryCols.value - 1) : t.files)
const moreCount = (t) => (t.files.length > galleryCols.value ? t.files.length - (galleryCols.value - 1) : 0)
const hasPreview = (t) => t.kind === 'fgroup' && (t.cat === 'video' || t.cat === 'image')
const groupIcon = (t) => (t.kind === 'tempgroup' ? 'fa-hourglass-half' : { video: 'fa-film', image: 'fa-image', audio: 'fa-music', data: 'fa-file-lines' }[t.cat] || 'fa-file')
const groupLabel = (g) => `${t(`outputs.group.label.${g.kind === 'tempgroup' ? 'temp' : g.cat}.${g.count === 1 ? 'one' : 'other'}`, { n: g.count })}${g.bytes ? ` · ${sizeText(g.bytes)}` : ''}`
const openFile = (f) => { if (!props.offline) current.value = viewable.value.indexOf(f) }
const current = ref(null), dpx = ref(null), dpxReview = ref(false), dpxStart = ref(0)
/** The sequences in this list (a single DPX file is not a sequence to collapse), and how many are open now. */
const seqCount = computed(() => tiles.value.filter((t) => t.kind === 'dpx' && t.frames.length > 1).length)
/** The run's data files (usually one json): a `Data File` button in the main row (right of the Main Video tile, or of the sequence tile), once per run, and a popup with the text (Lucas, 2026-11-21). No data file, no button. */
const dataFiles = computed(() => dataFilesOf(galleryTiles(realFiles.value)))
const dataOpen = ref(false)
const firstSeqKey = computed(() => (tiles.value.find((t) => t.kind === 'dpx' && t.frames.length > 1) || {}).key)
const showDataHere = (t) => dataFiles.value.length > 0 && t.key === firstSeqKey.value
const dataSeqHidden = computed(() => !!tiles.value.find((t) => t.key === firstSeqKey.value)?.paired)   // a stereo pair draws no sequence tile: the Data File button moves to the toolbar
// View All Frames: the frame picker of a stereo pair, a popup over the Outputs window (closed until asked for).
const picker = ref('')
const picked = computed(() => (picker.value ? tiles.value.find((x) => x.key === picker.value) || null : null))
// Esc closes the picker only when no viewer is open over it (they handle their own Esc).
const onPickerKey = (e) => { if (e.key === 'Escape' && picker.value && !dpx.value && !eyePair.value) { e.stopImmediatePropagation(); e.preventDefault(); picker.value = '' } }
window.addEventListener('keydown', onPickerKey, true)
onBeforeUnmount(() => window.removeEventListener('keydown', onPickerKey, true))
const pairTile = (t) => ({ key: t.key, frames: t.rows })
const eyePair = ref(null)
const openPair = (t, i) => { if (!props.offline) eyePair.value = { rows: t.rows, start: i } }
const loadAllFrames = (seqs) => startJob({ podId: props.podId, items: seqs.map((q) => ({ src_dir: srcOf(q), frames: q.frames.length, stem: stemOf(q) })), skipExisting: true })
const dataLabel = computed(() => (dataFiles.value.length > 1 ? t('outputs.data.buttonMany', { n: dataFiles.value.length }) : t('outputs.data.button')))
const openCount = computed(() => tiles.value.filter((t) => t.kind === 'dpx' && t.frames.length > 1 && !t.paired && isExpanded(t)).length)
const frameNo = (f) => /(\d+)\.dpx$/i.exec(f.filename)?.[1] ?? f.filename
/** A frame of an expanded sequence opens the quick-look viewer on that frame. */
// Row two (DPX Frame Outputs) shows frames 1, 5, 10 and 15 of a slot's sequence, in four columns (Lucas, 2026-11-25: 'dpx frame outputs ... 1 5 10 15 that is enough', '4 fucking cols'); a stereo row (several filled slots) shows each slot's first frame only. A frame the sequence does not have is left out. Frame 1 is the decoded or pod-made first frame; the others come from the pod's frame previews.
const EYE_FRAMES = [0, 4, 9, 14]
/** The Left / Right choice of a stereo element's frame previews; anything else (Overall, Side By Side) shows under Both only. */
const eyeHidden = (t) => !!t.pair && eyeView.value !== 'both' && (t.kind === 'eyeframe' || t.head === 'eye') && (t.eye || t.group) !== eyeView.value
const eyeIdxs = (slot) => EYE_FRAMES.filter((i) => i < slot.frames.length)
const openAt = (t, i) => { if (props.offline) return; dpxReview.value = false; dpxStart.value = i; dpx.value = t }
const reviewOf = (t) => { const it = sequenceItem(t); const d = it && renders.reviewFor(it); return d && (d.exists_local || d.exists_remote) ? d : null }
// "Play" on a finished review job (the Previews window) asks the store; the gallery that lists the sequence opens its viewer on the review video.
watch(() => renders.play, (p) => {
  if (!p) return
  const tile = tiles.value.find((t) => { const it = sequenceItem(t); return it && it.dir === p.dir && it.name === p.name })
  if (tile && !props.offline) { dpxReview.value = !!p.review; dpx.value = tile; renders.play = null }
})
const thumbHeader = ref({})   // DPX tile key -> the first frame's header colour fields, once its preview has decoded it (the chips show them)
const thumbState = ref({})   // DPX tile key -> its preview's state (ready and empty replace the film icon)
const problemCounts = ref({})   // DPX tile key -> how many of its frames were found empty (once the viewer has loaded or cached them)
const open = (t) => { if (props.offline) return; if (t.kind === 'dpx') { dpxReview.value = false; dpxStart.value = 0; dpx.value = t } else current.value = viewable.value.indexOf(t.file) }
// An open viewer holds the list above it (PodOutputsModal): a refresh while a render writes frames must not swap the files under it, which would close it
const holdList = inject('viewerHold', null)
let releaseList = null
const letGo = () => { releaseList?.(); releaseList = null }
watch(() => current.value !== null || !!dpx.value || !!eyePair.value, (open) => { if (open) releaseList ||= holdList?.() || null; else letGo() })
onBeforeUnmount(letGo)
watch(() => props.files, () => { current.value = null; dpx.value = null; eyePair.value = null; picker.value = ''; problemCounts.value = {} })
</script>

<style scoped>
.gallery { display: grid; grid-template-columns: repeat(auto-fill, minmax(9.5rem, 1fr)); gap: 0.5rem; }
.cell { display: flex; flex-direction: column; gap: 0.25rem; min-width: 0; }
.cell.wide { grid-column: 1 / -1; }
.cell .tile { width: 100%; }
.cell.wide .tile { max-width: 9.5rem; }
/* a sequence row: header across, the first-frame tile at the left, the filmstrip filling the rest of the row, the expanded frame list across below */
.cell.seq { display: grid; grid-template-columns: 9.5rem auto minmax(0, 1fr); column-gap: 0.5rem; row-gap: 0.25rem; align-items: start; }
.cell.eyeempty { grid-column: 1 / -1; opacity: 0.7; }
/* ADR-058: with the eye slots on, the four slots of an element (Overall, Left Eye, Right Eye, Side By Side) sit on ONE row: a four column grid, each slot one column, Overall always starting a row */
.gallery.eyegrid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.gallery.eyegrid .cell.eyeempty, .gallery.eyegrid .cell.eyecard { grid-column: auto; opacity: 1; }
.gallery.eyegrid .cell.eyeempty { opacity: 0.7; }
.gallery.eyegrid .cell[data-role="overall"] { grid-column-start: 1; }
.gallery.eyegrid .eyeph { width: 100%; }
.cell.eyehead { grid-column: 1 / -1; }
.picker-overlay { position: fixed; inset: 0; z-index: 2400; background: rgba(0, 0, 0, 0.75); display: flex; align-items: center; justify-content: center; padding: 1.5rem; }
.picker-card { background: #20232a; border: 1px solid rgba(255, 255, 255, 0.15); border-radius: 0.5rem; padding: 1rem; width: min(96vw, 1400px); max-height: 92vh; display: flex; flex-direction: column; }
.picker-body { overflow: auto; min-height: 0; }
.pairframe { cursor: default; display: flex; flex-direction: column; gap: 0.2rem; }
.pairbtns .btn { font-size: 0.7rem; flex: 1; }
.eyeheading { margin: 0.6rem 0 0.1rem; font-size: 0.85rem; font-weight: 600; color: var(--bs-secondary-color); border-bottom: 1px solid var(--bs-border-color); padding-bottom: 0.2rem; overflow-wrap: anywhere; }
.eyeheading:has(.btn-group) { padding-bottom: 0.55rem; margin-bottom: 0.35rem; }
.eyeph .stilltag { position: absolute; right: 0.4rem; bottom: 0.4rem; z-index: 2; font-size: 0.75rem; padding: 0 0.4rem; border-radius: 0.25rem; background: rgba(0, 0, 0, 0.7); color: #fff; }
.eyeph.filled { position: relative; padding: 0; overflow: hidden; border-style: solid; background: #20232a; cursor: pointer; }
.eyeph.filled.video { display: block; position: relative; }
.gallery.eyegrid .cell.span4 { grid-column: 1 / -1; }
.eyestrip { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 0.75rem; width: 100%; }   /* ONE row of four columns, the same columns as row one */
.eyestrip > .eyeph { width: 100%; min-width: 0; aspect-ratio: 16 / 9; }
.eyestrip > .eyeph.dashed { grid-column: 1 / -1; aspect-ratio: auto; }
.eyeframeno { position: absolute; left: 0.25rem; bottom: 0.15rem; padding: 0 0.3rem; border-radius: 0.2rem; background: rgba(0, 0, 0, 0.6); color: #fff; pointer-events: none; }
.eyeph.filled.dashed { border-style: dashed; background: transparent; cursor: default; opacity: 0.7; flex-direction: column; }
.eyeph.filled img { width: 100%; height: 100%; object-fit: cover; }
.eyeph.filled .fa-film { font-size: 1.6rem; }
.eyeph { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.25rem; width: 220px; aspect-ratio: 16 / 9; margin-top: 0.35rem; border: 1px dashed var(--bs-border-color); border-radius: 0.25rem; color: var(--bs-secondary-color); }
.eyeph .fa-image { font-size: 1.6rem; }
.cell.seq > .head, .cell.seq > .frames { grid-column: 1 / -1; }
/* the Main Video tile sits beside the sequence tile (column 2, as tall as the row, the picture 9.5rem high with its own width), the filmstrip keeps column 3 */
/* column 2 holds the Main Video tile and, to its right on the same row, the Data File button (vertically centred on the tiles) */
.cell.seq > .seqside { grid-column: 2; display: flex; align-items: flex-start; gap: 0.5rem; min-width: 0; }
/* the pictures of the main row share ONE height (`--picH`, the sequence tile's 6.5rem picture): the Main Video's width follows its own ratio (never squeezed to its caption), the Data File tile is a 9.5rem tile of that height */
.cell.seq { --picH: 6.5rem; }
/* (`.cell.wide .tile { max-width: 9.5rem }` above capped this tile at 152 px, which is what made the Main Video's picture a skinny box: the selector here must outrank it) */
.cell.wide .seqside .mainvideo { width: min-content; min-width: 7rem; max-width: none; flex: 0 0 auto; align-self: flex-start; }
.cell.wide .seqside .datatile { width: 9.5rem; flex: 0 0 auto; align-self: flex-start; }
.dthumb { height: var(--picH, 6.5rem); }
/* the previews of the sequence: two full rows below the main row */
.cell.seq > .seqstrip { grid-column: 1 / -1; }
/* a collapsed group with previews: one full row of tiles, the last being '+N more' */
.gstrip { display: grid; gap: 0.5rem; align-items: start; }
.gstrip .tile { width: 100%; min-width: 0; }
.moretile { align-items: center; justify-content: center; min-height: 6.5rem; font-weight: 600; color: var(--bs-secondary-color); }
.head { display: flex; align-items: center; gap: 0.4rem; min-width: 0; padding: 0.15rem 0.1rem; font-size: 0.78rem; }
.headname { flex: 1 1 auto; min-width: 0; font-weight: 600; overflow-wrap: anywhere; }
.headcount { font-weight: 400; }
.headbtn { flex: 0 0 auto; margin-left: auto; }
.cap { overflow-wrap: anywhere; }
.group { display: flex; flex-direction: column; gap: 0.25rem; min-width: 0; }
.grouptile { width: 100%; }
.cell.wide .grouptile { max-width: 14rem; }
.grouprows { padding: 0.4rem; background: #1a1d23; border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 0.375rem; }
.rowlist { display: grid; grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr)); gap: 0.25rem; }
.rowlist.media { grid-template-columns: repeat(auto-fill, minmax(9.5rem, 1fr)); }
.grow { display: flex; flex-direction: column; gap: 0.15rem; padding: 0.25rem 0.4rem; font-size: 0.72rem; text-align: left; background: #20232a; border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 0.25rem; color: inherit; cursor: pointer; min-width: 0; }
.grow:hover:not(:disabled) { border-color: #508cff; }
.gname { min-width: 0; }
.frames { padding: 0.4rem; background: #1a1d23; border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 0.375rem; }
.framelist { display: grid; grid-template-columns: repeat(auto-fill, minmax(7.5rem, 1fr)); gap: 0.25rem; }
.frame { display: flex; justify-content: space-between; gap: 0.4rem; padding: 0.15rem 0.4rem; font-size: 0.72rem; background: #20232a; border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 0.25rem; color: inherit; cursor: pointer; }
.fthumb { width: 2.8rem; height: 1.6rem; object-fit: cover; border-radius: 0.15rem; flex: 0 0 auto; }
.frame.hasprev { flex-direction: column; align-items: stretch; }
.frame.hasprev .fthumb { width: 100%; height: auto; aspect-ratio: 16 / 9; }
.frameline { display: flex; justify-content: space-between; align-items: center; gap: 0.4rem; }
.head .headbtn + .headbtn { margin-left: 0; }
.frame:hover:not(:disabled) { border-color: #508cff; }
.tile { position: relative; display: flex; flex-direction: column; gap: 0.25rem; padding: 0.25rem; background: #20232a; border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 0.375rem; color: inherit; text-align: left; cursor: pointer; }
.tile:disabled { cursor: default; opacity: 0.8; }
.tile:hover:not(:disabled) { border-color: #508cff; }
.thumb { width: 100%; height: 6.5rem; object-fit: cover; border-radius: 0.25rem; background: #14161b; }
.cap { font-size: 0.72rem; color: var(--bs-secondary-color); }
.dpxbadge { position: relative; z-index: 1; }
.dpxbadge.over { position: absolute; left: 0.3rem; bottom: 0.3rem; margin: 0 !important; padding: 0 0.3rem; background: rgba(0, 0, 0, 0.65); color: #fff; border-radius: 0.2rem; }
.rbadges { position: absolute; right: 0.3rem; bottom: 0.3rem; z-index: 1; display: flex; flex-direction: column; align-items: flex-end; gap: 0.15rem; }
.rbadges .badge { font-weight: 400; }
.tag { position: absolute; top: 0.4rem; left: 0.4rem; font-weight: 400; }
</style>
