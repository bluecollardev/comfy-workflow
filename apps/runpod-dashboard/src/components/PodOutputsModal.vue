<template>
  <BModal :model-value="true" :title="$t('outputs.title', { name: pod.name })" size="xl" scrollable lazy no-footer data-testid="pod-outputs-modal" @update:model-value="(v) => !v && $emit('close')">
    <div class="mb-2" data-testid="pod-outputs-toolbar">
      <div class="small text-body-secondary mb-2">{{ $t('outputs.buttonTitle') }}</div>
      <div class="d-flex justify-content-end gap-2 flex-nowrap">   <!-- one row: Save and Publish carry their words, the rest are icons (the words stay as tooltip and accessible name) -->
        <BButton v-if="canSave && all.length > 1" variant="outline-light" size="sm" class="text-nowrap" data-testid="pod-outputs-save-all" @click="saveFiles(all.flatMap((r) => r.files), $t('outputs.title'))"><i class="fa-solid fa-hard-drive me-1"></i>{{ $t(saveOutput ? 'volumes.saveOutput' : 'volumes.saveShared') }}</BButton>
        <span v-if="all.length > 1" v-tip="canZip ? $t('outputs.tipZipAll') : $t('outputs.zipApp')" class="tipwrap"><BButton variant="outline-light" size="sm" class="text-nowrap" :disabled="!canZip || zipping || !anyBase" data-testid="pod-outputs-zip-all" @click="zipAll"><BSpinner v-if="zipping" small class="me-1" /><i v-else class="fa-solid fa-file-zipper"></i><span class="visually-hidden">{{ $t('outputs.zipAllRuns') }}</span></BButton></span>
        <BButton variant="outline-light" size="sm" class="text-nowrap" data-testid="pod-outputs-previews" v-tip="$t('outputs.dpx.tipGenerate')" @click="previewsOpen = true"><BSpinner v-if="batchRunning || renderJob" small class="me-1" /><i v-else class="fa-regular fa-images"></i><span :class="batchRunning ? 'ms-1' : 'visually-hidden'">{{ batchRunning ? $t('outputs.dpx.generating', { done: batchDone, total: batchTotal }) : $t('outputs.dpx.previews') }}</span><span v-if="renderJob" class="ms-1 text-info" data-testid="pod-outputs-render-button-status">· {{ renderJob.state === 'pulling' ? $t('outputs.render.buttonSyncing') : $t('outputs.render.buttonRendering', { done: renderJob.frames_done || 0, total: renderJob.frames_total || 0 }) }}</span></BButton>
        <BButton v-if="genItems.length && !publishStore.old" variant="outline-light" size="sm" class="text-nowrap" v-tip="$t('outputs.tipDelivery')" data-testid="pod-outputs-delivery" @click="deliveryOpen = true"><i class="fa-solid fa-clapperboard"></i><span class="visually-hidden">{{ $t('delivery.button') }}</span></BButton>
        <BButton v-if="!publishStore.old" variant="outline-light" size="sm" class="text-nowrap" :title="$t('publish.buttonTitle')" data-testid="pod-outputs-publish" @click="publishOpen = true"><i class="fa-solid fa-cloud-arrow-up me-1"></i>{{ $t('publish.button') }}</BButton>
        <BButton variant="outline-light" size="sm" class="text-nowrap" data-testid="pod-outputs-refresh" v-tip="$t('outputs.tipRefresh')" @click="refresh"><i class="fa-solid fa-rotate"></i><span class="visually-hidden">{{ $t('outputs.refresh') }}</span></BButton>
      </div>
    </div>
    <div v-if="!srcStorage && !base && !s3ok && !(activeVolumeId && (vol.loading || vol.failed))" class="alert alert-warning py-2 small" data-testid="pod-outputs-offline">{{ $t('outputs.startPod', { volume: volumeName || pod.name }) }}</div>
    <div v-if="!srcStorage && activeVolumeId && vol.loaded && !vol.ok && (!base || vol.failed)" class="alert alert-info py-2 small d-flex align-items-center gap-2 flex-wrap" data-testid="pod-outputs-s3-unavailable">
      <span data-testid="pod-outputs-volume-error">{{ vol.restart ? $t('outputs.dpx.reason.restart') : vol.keysMissing ? $t('outputs.s3Keys') : $t('outputs.volumeError', { reason: vol.reason }) }}</span>
      <BButton v-if="vol.keysMissing" variant="outline-primary" size="sm" data-testid="pod-outputs-open-config" @click="openConfig">{{ $t('outputs.s3KeysButton') }}</BButton>
    </div>
    <!-- What failed to generate for this pod (the Frame Previews job's error and failed frames, failed preview sequences, the graph failures log): collapsed, absent when there is nothing -->
    <details v-if="genErrors.length" class="mb-3 px-3 py-2 rounded border border-warning-subtle" data-testid="pod-outputs-generation-errors">
      <summary class="small fw-semibold" role="button" data-testid="pod-outputs-generation-errors-summary"><i class="fa-solid fa-triangle-exclamation text-warning me-1"></i>{{ $t('outputs.errors.title', { n: genErrors.length }) }}</summary>
      <div v-if="canRelaunch() && (fpState.job?.pod_id === pod.id)" class="d-flex align-items-center gap-2 flex-wrap my-2">
        <BButton variant="outline-primary" size="sm" :title="$t('outputs.frames.relaunchTitle')" data-testid="pod-outputs-errors-relaunch" @click="relaunchJob()"><i class="fa-solid fa-rotate-right me-1"></i>{{ $t('outputs.frames.relaunch') }}</BButton>
        <span v-if="fpState.needsPod" class="small text-warning" data-testid="pod-outputs-errors-needs-pod">{{ $t('outputs.frames.needsPodNone') }}</span>
      </div>
      <table class="table table-sm table-borderless small mb-0 align-middle"><tbody>
        <tr v-for="e in genErrors" :key="e.id" data-testid="pod-outputs-generation-error">
          <td class="text-break"><span class="badge text-bg-secondary me-1">{{ $t(`outputs.errors.kind.${e.kind}`) }}</span><span class="font-monospace">{{ e.what }}</span></td>
          <td class="text-break text-body-secondary">{{ e.reason }}</td>
          <td class="text-nowrap text-body-secondary">{{ e.time }}</td>
        </tr>
      </tbody></table>
    </details>
    <div class="d-flex align-items-center gap-2 flex-wrap small mb-2" data-testid="pod-outputs-sources">   <!-- where the runs come from, chosen before the folder: this pod, its volume, this PC, any other volume, any ready storage (Wasabi, S3) -->
      <label class="text-body-secondary mb-0 row-label" for="outputs-source">{{ $t('outputs.source') }}</label>
      <div class="position-relative" style="min-width: 24rem" data-testid="pod-outputs-source-combo" @focusout="onSourceFocusOut">
        <div class="input-group input-group-sm">
          <input id="outputs-source" :value="sourceOpen ? sourceText : currentLabel" type="text" role="combobox" aria-autocomplete="list" :aria-expanded="sourceOpen ? 'true' : 'false'" aria-controls="outputs-source-list" autocomplete="off" class="form-control" :placeholder="$t('outputs.sourceType')" :aria-label="$t('outputs.source')" :title="$t('outputs.sourceTitle')" data-testid="pod-outputs-source-box" @focus="sourceOpen = true; $event.target.select()" @input="sourceText = $event.target.value; sourceOpen = true" @keydown.enter.prevent="pickFirst" @keydown.esc.prevent="sourceOpen = false; sourceText = ''" @keydown.down.prevent="sourceOpen = true" />
          <button v-if="sourceIsSet" type="button" class="btn btn-outline-light" :aria-label="$t('outputs.sourceClear')" :title="$t('outputs.sourceClear')" data-testid="pod-outputs-source-clear" @mousedown.prevent @click="clearSource"><i class="fa-solid fa-circle-xmark"></i></button>
          <button type="button" class="btn btn-outline-light" :aria-label="$t('outputs.sourceOpen')" :title="$t('outputs.sourceOpen')" data-testid="pod-outputs-source-arrow" @mousedown.prevent @click="sourceOpen = !sourceOpen; sourceOpen && $event.currentTarget.parentElement.querySelector('input').focus()"><i class="fa-solid" :class="sourceOpen ? 'fa-chevron-up' : 'fa-chevron-down'"></i></button>
        </div>
        <ul v-show="sourceOpen" id="outputs-source-list" role="listbox" class="list-group position-absolute w-100 shadow mt-1 source-list" style="z-index: 1060" data-testid="pod-outputs-source-list">
          <template v-for="(o, i) in shownSourceOptions" :key="o.label">
            <li v-if="!i || shownSourceOptions[i - 1].group !== o.group" role="presentation" class="list-group-item py-1 small text-body-secondary text-uppercase fw-semibold bg-body-tertiary" style="font-size: 0.7rem" data-testid="pod-outputs-source-group">{{ $t(`outputs.sourceGroup_${o.group}`) }}</li>
            <li role="option" tabindex="-1" class="list-group-item list-group-item-action py-1 small d-flex align-items-center gap-2" :class="{ 'text-body-secondary': o.dim, 'fw-semibold': o.kind === 'filter' && o.id === sourceFilter }" :aria-selected="o.kind === 'filter' && o.id === sourceFilter ? 'true' : 'false'" :aria-disabled="o.dim ? 'true' : 'false'" data-testid="pod-outputs-source-option" :data-kind="o.kind" :data-id="o.id" @mousedown.prevent="pickSource(o)">
              <i class="fa-solid" style="width: 1rem" :class="o.kind === 'storage' ? 'fa-bucket' : o.kind === 'local' ? 'fa-laptop' : o.kind === 'volume' ? 'fa-hard-drive' : o.id === 'pod' ? 'fa-server' : o.id === 'volume' ? 'fa-hard-drive' : 'fa-layer-group'"></i>
              <span class="flex-grow-1">{{ o.label }}</span><i v-if="o.kind === 'filter' && o.id === sourceFilter" class="fa-solid fa-check text-success"></i>
            </li>
          </template>
          <li v-if="!shownSourceOptions.length" class="list-group-item small text-body-secondary" data-testid="pod-outputs-source-none">{{ $t('outputs.sourceNone') }}</li>
        </ul>
      </div>
    </div>
    <div v-if="!srcStorage && !(activeVolumeId && (vol.ok || vol.loading))" class="d-flex align-items-center gap-3 small mb-1" data-testid="pod-outputs-stereo-toggle-row"><label class="mb-0"><input v-model="showStereo" type="checkbox" class="form-check-input me-1" data-testid="pod-outputs-show-stereo" />{{ $t('outputs.showStereo') }}</label></div>
    <div v-if="dl" class="dl-sticky"><DownloadPanel :key="dl.key" :items="dl.items" :label="dl.label" @close="dl = null" /></div>
    <div v-if="fromStorage && srcStorage === fromStorage.id" class="alert alert-info py-1 px-2 small d-flex align-items-center gap-2 flex-wrap mb-2" data-testid="pod-outputs-from-storage"><span class="badge text-bg-info" data-testid="pod-outputs-from-storage-badge">{{ fromStorage.name }}</span><span>{{ $t('outputs.fromStorage', { round: pod.round, bucket: fromStorage.bucket }) }}</span><BButton size="sm" variant="outline-light" class="ms-auto" data-testid="pod-outputs-from-storage-back" @click="clearSource">{{ $t('outputs.fromStorageBack') }}</BButton></div>
    <div v-if="srcStorage" class="mb-3" data-testid="pod-outputs-storage">   <!-- a storage (Wasabi, S3, the BH bucket) or this PC as the Source: its folders as buttons, its videos and files below, read-only -->
      <nav class="d-flex align-items-center gap-1 flex-wrap small mb-1" :aria-label="$t('outputs.volumeBreadcrumb')" data-testid="pod-outputs-storage-breadcrumb">
        <i class="fa-solid text-body-secondary me-1" :class="srcStorage === LOCAL ? 'fa-laptop' : 'fa-bucket'"></i>
        <BButton variant="link" size="sm" class="p-0" data-testid="pod-outputs-storage-crumb" data-prefix="" @click="goStorage('')">{{ storageBucket }}</BButton>
        <template v-for="c in storageCrumbs" :key="c.prefix"><span class="text-body-secondary">›</span><BButton variant="link" size="sm" class="p-0" data-testid="pod-outputs-storage-crumb" :data-prefix="c.prefix" @click="goStorage(c.prefix)">{{ c.name }}</BButton></template>
      </nav>
      <div v-if="stor.loading" class="text-body-secondary small" data-testid="pod-outputs-storage-loading"><BSpinner small class="me-2" />{{ $t('volumes.bhLoading') }}</div>
      <div v-else-if="stor.error" class="alert alert-warning py-1 px-2 small d-flex align-items-center gap-2 mb-1" data-testid="pod-outputs-storage-error">{{ stor.error }}<BButton size="sm" variant="outline-primary" @click="goStorage(stor.prefix)">{{ $t('volumes.bhRetry') }}</BButton></div>
      <div v-else class="d-flex gap-1 flex-wrap" data-testid="pod-outputs-storage-folders"><BButton v-for="f in stor.folders" :key="f" variant="outline-light" size="sm" data-testid="pod-outputs-storage-folder" :data-name="f" @click="goStorage(`${stor.prefix}${f}/`)"><i class="fa-regular fa-folder me-1"></i>{{ f }}</BButton><span v-if="!stor.folders.length && !stor.files.length" class="text-body-secondary small">{{ $t('volumes.bhEmpty') }}</span><BButton v-if="canSave && (stor.folders.length || stor.files.length)" variant="outline-light" size="sm" class="ms-auto" data-testid="pod-outputs-save-folder" @click="saveFolder"><i class="fa-solid fa-hard-drive me-1"></i>{{ $t('volumes.saveFolder') }}</BButton></div>
      <div v-if="stor.truncated" class="text-warning small mt-1">{{ $t(stor.deepTruncated ? 'outputs.belowTruncated' : 'volumes.bhTruncated') }}</div>
      <div v-if="stor.deepLoading" class="text-body-secondary small mt-1" data-testid="pod-outputs-storage-below-loading"><BSpinner small class="me-2" />{{ $t('outputs.belowLoading') }}</div>
      <div v-if="stor.deepError" class="alert alert-warning py-1 px-2 small mt-1 mb-0" data-testid="pod-outputs-storage-below-error">{{ stor.deepError }}</div>
    </div>
    <div v-if="!srcStorage && activeVolumeId && (vol.ok || vol.loading)" class="mb-3" data-testid="pod-outputs-volume">
      <div class="d-flex align-items-center gap-2 flex-wrap small mb-2" data-testid="pod-outputs-scope">
        <span class="text-body-secondary row-label">{{ $t('outputs.scope') }}</span>
        <div class="btn-group btn-group-sm" role="group">
          <button v-if="pod.round" type="button" class="btn btn-outline-light" :class="{ active: scope === 'round' }" data-testid="pod-outputs-scope-round" :title="$t('outputs.scopeRoundTitle')" @click="setScope('round')">{{ $t('outputs.scopeRound', { round: pod.round }) }}</button>
          <button type="button" class="btn btn-outline-light" :class="{ active: scope === 'all' }" data-testid="pod-outputs-scope-all" :title="$t('outputs.scopeAllTitle')" @click="setScope('all')">{{ $t('outputs.scopeAll') }}</button>
        </div>
        <span v-if="!(scope === 'all' && volAll.running)" class="text-body-secondary" data-testid="pod-outputs-scope-count">{{ $t('outputs.scopeCount', { n: all.length, files: fileCount(all), total: fileCount(mergeWithVolume(shotRuns, vol.runs)) }) }}<template v-if="(scope === 'folder' || scope === 'round') && hiddenByFolder"> · {{ $t('outputs.scopeHidden', { n: hiddenByFolder }) }}</template></span>
      </div>
      <nav class="d-flex align-items-center gap-1 flex-wrap small mb-1" :class="{ 'opacity-50': allActive }" :title="allActive ? $t('outputs.all.crumbNote') : ''" :aria-label="$t('outputs.volumeBreadcrumb')" data-testid="pod-outputs-breadcrumb">
        <i class="fa-solid fa-hard-drive text-body-secondary me-1"></i>
        <BButton variant="link" size="sm" class="p-0" data-testid="pod-outputs-crumb" data-prefix="" @click="go('')">{{ $t('outputs.volumeRoot') }}</BButton>
        <template v-for="c in crumbs" :key="c.prefix"><span class="text-body-secondary">›</span><BButton variant="link" size="sm" class="p-0" data-testid="pod-outputs-crumb" :data-prefix="c.prefix" @click="go(c.prefix)">{{ c.name }}</BButton></template>
      </nav>
      <div v-if="scope === 'all' && volAll.running" class="d-flex align-items-center gap-2 small mb-1" data-testid="pod-outputs-all-loading"><BSpinner small /><span data-testid="pod-outputs-all-loading-text">{{ volAll.progress ? $t('outputs.all.listingCount', { files: volAll.filesSeen.toLocaleString('en-US'), folders: volAll.foldersSeen.toLocaleString('en-US') }) : $t('outputs.all.listing') }}</span><BButton size="sm" variant="outline-warning" data-testid="pod-outputs-all-stop" @click="stopAll"><i class="fa-solid fa-stop me-1"></i>{{ $t('outputs.all.stop') }}</BButton></div>
      <div v-else-if="scope === 'all' && volAll.stopped" class="text-warning small mb-1" data-testid="pod-outputs-all-stopped">{{ $t('outputs.all.stopped') }}</div>
      <div v-else-if="scope === 'all' && volAll.error" class="alert alert-warning py-1 px-2 small d-flex align-items-center gap-2 mb-1" data-testid="pod-outputs-all-error"><span data-testid="pod-outputs-all-error-text">{{ volAll.error }}</span><BButton size="sm" variant="outline-primary" data-testid="pod-outputs-all-retry" @click="ensureAll(true)">{{ $t('outputs.all.retry') }}</BButton></div>
      <div v-if="vol.loading" class="text-body-secondary small" data-testid="pod-outputs-volume-loading"><BSpinner small class="me-2" />{{ scope === 'all' ? $t('outputs.volumeLoading', { path: `output/${vol.prefix}`.replace(/\/$/, '') }) : $t('outputs.folderLoading') }}</div>
      <div v-if="roundMissing && !vol.loading" class="alert alert-info py-2 small mb-1" data-testid="pod-outputs-round-none"><i class="fa-solid fa-circle-info me-1"></i>{{ $t('outputs.roundNone', { round: pod.round }) }}
        <span v-if="storageLook === 'looking'" data-testid="pod-outputs-round-looking"><BSpinner small class="mx-1" />{{ $t('outputs.roundLooking') }}</span>
        <span v-else-if="storageLook === 'none'" data-testid="pod-outputs-round-nowhere">{{ $t('outputs.roundNotInStorage', { names: storageChecked }) }}</span>
        <span v-else-if="storageLook === 'nostorage'" data-testid="pod-outputs-round-nostorage">{{ $t('outputs.roundNoStorage') }}</span>
        <template v-else-if="storageLook === 'found' && storageCopy">{{ $t('outputs.roundInStorage', { name: storageCopy.name }) }}<BButton size="sm" variant="outline-primary" class="ms-2" data-testid="pod-outputs-open-storage-copy" @click="openStorageCopy()">{{ $t('outputs.openStorageCopy', { name: storageCopy.name }) }}</BButton></template></div>
      <div v-if="!roundMissing && (!vol.loading || vol.streaming)">
        <div class="d-flex align-items-center gap-3 small mb-1" data-testid="pod-outputs-stereo-toggle-row"><label class="mb-0"><input v-model="showStereo" type="checkbox" class="form-check-input me-1" data-testid="pod-outputs-show-stereo" />{{ $t('outputs.showStereo') }}</label></div>
        <div class="d-flex align-items-center gap-3 small mb-1" data-testid="pod-outputs-empty-toggle-row"><label class="mb-0"><input v-model="hideEmpty" type="checkbox" class="form-check-input me-1" data-testid="pod-outputs-hide-empty" />{{ $t('outputs.hideEmpty') }}</label><span v-if="hideEmpty && emptyHidden" class="text-body-secondary" data-testid="pod-outputs-empty-hidden">{{ $t('outputs.emptyHidden', { n: emptyHidden }) }}</span></div>
        <div class="d-flex gap-1 flex-wrap" data-testid="pod-outputs-folders"><BButton v-for="f in shownFolders" :key="f" variant="outline-light" size="sm" data-testid="pod-outputs-folder" :data-name="f" :data-empty="vol.info[f]?.empty ? 'true' : 'false'" :class="{ 'opacity-50': vol.info[f]?.empty }" @click="go(vol.prefix ? `${vol.prefix}/${f}` : f)"><i class="fa-regular fa-folder me-1"></i>{{ f }}<span v-if="vol.info[f]?.empty" class="ms-1 text-body-secondary" data-testid="pod-outputs-folder-empty">{{ $t('outputs.emptyTag') }}</span></BButton></div>
        <div v-if="sourceFilter === 'volume' && !allSnap && !vol.runs.length && vol.folders.length" class="text-body-secondary small mt-1" data-testid="pod-outputs-volume-hint"><i class="fa-solid fa-circle-info me-1"></i>{{ $t('outputs.source_volumeHint') }}</div>
        <div v-if="vol.partialWhy" class="text-warning small mt-1" data-testid="pod-outputs-partial"><i class="fa-solid fa-triangle-exclamation me-1"></i>{{ $t('outputs.volumePartial', { why: vol.partialWhy }) }}</div>
        <div v-else-if="vol.capped" class="text-warning small mt-1" data-testid="pod-outputs-capped">{{ allActive ? $t('outputs.all.capped', { n: vol.shownCount.toLocaleString('en-US'), total: vol.total.toLocaleString('en-US') }) : $t('outputs.volumeCapped', { n: vol.shownCount, total: vol.total }) }}</div>
        <div v-if="vol.note" class="text-body-secondary small mt-1" data-testid="pod-outputs-volume-note">{{ vol.note }}</div>
      </div>
    </div>
    <div class="d-flex align-items-center justify-content-between flex-wrap gap-2 small mb-3" data-testid="outputs-toolbar">
      <div class="d-flex align-items-center gap-2 flex-grow-1" data-testid="pod-outputs-name-filter-row">
        <BFormInput v-model="nameFilter" size="sm" type="search" :placeholder="$t('outputs.nameFilterPlaceholder')" :aria-label="$t('outputs.nameFilter')" style="max-width: 24rem" data-testid="pod-outputs-name-filter" />
        <BButton v-if="nameFilter" variant="outline-light" size="sm" data-testid="pod-outputs-name-filter-clear" @click="nameFilter = ''">{{ $t('outputs.nameFilterClear') }}</BButton>
        <span v-if="nameFilter.trim()" class="text-body-secondary" data-testid="pod-outputs-name-filter-count">{{ $t('outputs.nameFilterCount', { n: matchCount }) }}</span>
        <BButton v-if="incompleteTotal" variant="outline-light" size="sm" :aria-pressed="groupView.showIncomplete ? 'true' : 'false'" :title="$t('outputs.incomplete.title')" data-testid="outputs-incomplete-show" @click="setShowIncomplete(!groupView.showIncomplete)"><i class="fa-solid me-1" :class="groupView.showIncomplete ? 'fa-eye-slash' : 'fa-eye'"></i>{{ groupView.showIncomplete ? $t('outputs.incomplete.hide', { n: incompleteTotal }) : $t('outputs.incomplete.show', { n: incompleteTotal }) }}</BButton>
        <span v-if="hiddenRuns" class="text-body-secondary" data-testid="outputs-incomplete-hidden">{{ $t('outputs.incomplete.hiddenRuns', { n: hiddenRuns }) }}</span>
      </div>
      <div v-if="all.length > PAGE_SIZES[0]" class="d-flex align-items-center justify-content-end flex-wrap gap-3" data-testid="outputs-pager">
        <div class="d-flex align-items-center gap-2" data-testid="outputs-pager-nav">
          <BButton size="sm" variant="outline-light" :disabled="runsPage.cur <= 1" data-testid="outputs-pager-prev" @click="runPaging.page = runsPage.cur - 1">{{ $t('outputs.pager.previous') }}</BButton>
          <span data-testid="outputs-pager-page">{{ $t('outputs.pager.page', { x: runsPage.cur, y: runsPage.pages }) }}</span>
          <BButton size="sm" variant="outline-light" :disabled="runsPage.cur >= runsPage.pages" data-testid="outputs-pager-next" @click="runPaging.page = runsPage.cur + 1">{{ $t('outputs.pager.next') }}</BButton>
        </div>
        <div class="d-flex align-items-center gap-3" data-testid="outputs-pager-meta">
          <label class="d-flex align-items-center gap-1">{{ $t('outputs.pager.perPage') }}<select v-model.number="runPaging.size" class="form-select form-select-sm w-auto" data-testid="outputs-pager-size"><option v-for="n in PAGE_SIZES" :key="n" :value="n">{{ n }}</option></select></label>
          <span class="text-body-secondary" data-testid="outputs-pager-shown">{{ $t('outputs.pager.shown', { shown: runsPage.rows.length, total: runsPage.total }) }}</span>
        </div>
      </div>
    </div>
    <label v-if="shot" class="d-flex align-items-center gap-2 small mb-3" data-testid="pod-outputs-shot-filter">
      <input v-model="onlyShot" type="checkbox" class="form-check-input mt-0" />{{ $t('outputs.onlyShot', { shot }) }}
      <span v-if="onlyShot && hidden" class="text-body-secondary">{{ $t('outputs.hiddenRuns', { n: hidden }) }}</span>
    </label>
    <div v-if="!all.length && !vol.loading && !(srcStorage && (stor.loading || stor.deepLoading))" class="text-body-secondary small" data-testid="pod-outputs-empty">{{ vol.ok ? $t('outputs.volumeNoRuns') : $t(onlyShot && runs.length ? 'outputs.noRunsShot' : 'outputs.noRuns', { shot }) }}</div>
    <div v-for="r in runsPage.rows" :key="r.prompt_id" class="mb-4" data-testid="pod-outputs-run" :data-prompt="r.prompt_id" :data-source="r.source || 'pod'">
      <div class="d-flex align-items-baseline gap-2 flex-wrap mb-2 small" data-testid="pod-outputs-run-title">
        <template v-if="r.source === 'volume' || r.source === 'storage' || r.source === 'local'"><span class="fw-semibold font-monospace" data-testid="pod-outputs-folder-name" :title="`output/${r.folder}`">{{ r.folder.split('/').pop() || $t('outputs.volumeRoot') }}</span><span class="text-body-secondary font-monospace">{{ r.folder.split('/').slice(0, -1).join('/') }}</span></template>
        <template v-else-if="r.workflow"><span class="fw-semibold font-monospace" data-testid="pod-outputs-workflow" :title="r.workflow">{{ runName(r) }}</span><span class="text-body-secondary font-monospace" :title="r.workflow">{{ folderOf(r.workflow) }}</span></template>
        <template v-else-if="r.guess"><span class="fw-semibold font-monospace" data-testid="pod-outputs-workflow" :title="$t('outputs.guessTitle')">≈ {{ r.guess }}</span><span class="text-body-secondary">{{ $t('outputs.guessed') }}</span></template>
        <span v-else class="fw-semibold text-body-secondary" data-testid="pod-outputs-workflow">{{ $t('outputs.unnamed') }}</span>
        <span v-if="r.chunk_count > 1" class="badge text-bg-info" data-testid="pod-outputs-chunks" :data-chunks="r.chunk_count" :title="$t('outputs.chunkBadgeTitle')">{{ $t('outputs.chunkBadge', { n: r.chunk_count }) }}</span>
        <BButton v-if="r.chunk_count > 1" variant="link" size="sm" class="p-0" :aria-expanded="chunksOpen[r.prompt_id] ? 'true' : 'false'" data-testid="pod-outputs-chunks-toggle" @click="chunksOpen[r.prompt_id] = !chunksOpen[r.prompt_id]">{{ chunksOpen[r.prompt_id] ? $t('outputs.chunkHide') : $t('outputs.chunkShow') }}</BButton>
        <span v-if="r.saved" class="badge text-bg-secondary" data-testid="pod-outputs-saved" :title="$t('outputs.savedTitle')">{{ $t('outputs.saved') }}</span>
        <span v-if="r.source === 'volume'" class="badge text-bg-info" data-testid="pod-outputs-source" data-source="volume" :title="$t('outputs.sourceVolumeTitle')">{{ $t('outputs.sourceVolume') }}</span>
        <span v-else-if="r.source === 'local'" class="badge text-bg-secondary" data-testid="pod-outputs-source" data-source="local" :title="$t('outputs.source_localTitle')">{{ $t('outputs.source_local') }}</span>
        <span v-else-if="r.source === 'storage'" class="badge text-bg-warning" data-testid="pod-outputs-source" data-source="storage" :title="$t('outputs.sourceStorageTitle')">{{ $t('outputs.sourceStorage') }}</span>
        <span v-else-if="r.source === 'pod'" class="badge text-bg-success" data-testid="pod-outputs-source" data-source="pod" :title="$t('outputs.sourcePodTitle')">{{ $t('outputs.sourcePod') }}</span>
        <span v-if="r.source === 'volume' || r.source === 'storage' || r.source === 'local'" class="text-body-secondary ms-auto" data-testid="pod-outputs-volume-run">{{ $t('outputs.volumeRun', { when: r.started_at ? new Date(r.started_at).toLocaleString() : '?', files: r.files.length, size: sizeText(r.files.reduce((n, f) => n + (f.bytes || 0), 0)) }) }}</span>
        <span v-else class="text-body-secondary ms-auto">{{ $t('outputs.run', { when: new Date(r.started_at).toLocaleString(), s: r.duration_s ?? '?' }) }} · <span class="font-monospace">{{ r.prompt_id.slice(0, 8) }}</span></span>
      </div>
      <div v-if="r.chunk_count > 1 && chunksOpen[r.prompt_id]" class="small text-body-secondary mb-2" data-testid="pod-outputs-chunk-list">
        <div v-for="c in r.chunks" :key="c.prompt_id" class="font-monospace" data-testid="pod-outputs-chunk-row" :data-prompt="c.prompt_id">{{ c.prompt_id.slice(0, 8) }} · {{ $t('outputs.chunkRow', { when: c.started_at ? new Date(c.started_at).toLocaleString() : '?', s: c.duration_s ?? '?', files: c.files.length }) }}</div>
      </div>
      <OutputsGallery hide-incomplete :stereo="showStereo" :files="r.files" :total-files="r.totalFiles || 0" :base="shownBase(r)" :scope="volumeId || pod.id" :volume-name="volumeName" :offline="!shownBase(r)" :zip-name="`${runName(r) || pod.name}-${idOf(r)}.zip`" :pod-id="pod.id" :pod-running="podRunning" :savable="canSave" :save-output="saveOutput" @save="(files) => saveFiles(files, runName(r) || pod.name)" />
    </div>
      <div v-if="all.length > PAGE_SIZES[0]" class="d-flex align-items-center justify-content-end flex-wrap gap-3 mt-2 mb-3" data-testid="outputs-bottom-pager">
        <div class="d-flex align-items-center gap-2" data-testid="outputs-bottom-pager-nav">
          <BButton size="sm" variant="outline-light" :disabled="runsPage.cur <= 1" data-testid="outputs-bottom-pager-prev" @click="runPaging.page = runsPage.cur - 1">{{ $t('outputs.pager.previous') }}</BButton>
          <span data-testid="outputs-bottom-pager-page">{{ $t('outputs.pager.page', { x: runsPage.cur, y: runsPage.pages }) }}</span>
          <BButton size="sm" variant="outline-light" :disabled="runsPage.cur >= runsPage.pages" data-testid="outputs-bottom-pager-next" @click="runPaging.page = runsPage.cur + 1">{{ $t('outputs.pager.next') }}</BButton>
        </div>
        <div class="d-flex align-items-center gap-3" data-testid="outputs-bottom-pager-meta">
          <label class="d-flex align-items-center gap-1">{{ $t('outputs.pager.perPage') }}<select v-model.number="runPaging.size" class="form-select form-select-sm w-auto" data-testid="outputs-bottom-pager-size"><option v-for="n in PAGE_SIZES" :key="n" :value="n">{{ n }}</option></select></label>
          <span class="text-body-secondary" data-testid="outputs-bottom-pager-shown">{{ $t('outputs.pager.shown', { shown: runsPage.rows.length, total: runsPage.total }) }}</span>
        </div>
      </div>
  </BModal>
  <BModal v-model="previewsOpen" :title="$t('outputs.dpx.previewsModalTitle')" size="xl" scrollable lazy ok-only :ok-title="$t('outputs.dpx.close')" data-testid="pod-outputs-previews-modal">
    <!-- What this window generates for: always on screen, never dismissed (docs/ADR-051): the preview batch and the render plan touch exactly this -->
    <BAlert :model-value="true" :variant="genEmpty ? 'warning' : 'info'" class="gen-scope-alert mb-2 py-1 px-2 small" data-testid="pod-outputs-generate-scope-alert" :data-scope="genEffective" :data-empty="genEmpty ? 'true' : 'false'">
      <!-- one compact summary row; the folders are a collapsed list (the alert scrolls away with the body: it never floats over the options) -->
      <div class="d-flex align-items-baseline gap-1 flex-wrap" data-testid="generate-scope-title">
        <strong>{{ $t('outputs.generate.alertTitle') }}</strong>
        <span v-if="genEffective === 'folder'">{{ $t('outputs.generate.alertFolder') }}</span>
        <span v-else data-testid="pod-outputs-generate-scope-all">{{ $t('outputs.generate.alertAll') }}</span>
        <span class="text-body-secondary">·</span>
        <span data-testid="pod-outputs-generate-scope-counts"><BSpinner v-if="listingBusy" small class="me-1" data-testid="generate-scope-loading" />{{ listingBusy ? $t('outputs.generate.checkingShort') : genEmpty ? $t(genEffective === 'folder' ? 'outputs.generate.emptyFolder' : 'outputs.generate.emptyAll') : $t(genStats.n === 1 ? 'outputs.generate.countsOne' : 'outputs.generate.counts', { n: genStats.n, frames: genStats.frames.toLocaleString('en-US') }) }}</span>
        <span class="text-body-secondary">·</span>
        <span class="text-body-secondary text-break" data-testid="pod-outputs-generate-scope-where">{{ $t('outputs.generate.on', { where: [pod.name, volumeName].filter(Boolean).join(' · ') }) }}</span>
        <BButton v-if="genEffective === 'all' && genFolders.length" variant="link" size="sm" class="p-0 ms-auto" data-testid="pod-outputs-generate-scope-more" :aria-expanded="genMore" @click="genMore = !genMore">{{ genMore ? $t('outputs.generate.hideFolders') : $t('outputs.generate.showFolders', { n: genFolders.length }) }}</BButton>
      </div>
      <div v-if="genEffective === 'folder'" class="d-flex align-items-center gap-2 mt-1" data-testid="generate-scope-list">
        <div class="gen-scope-row font-monospace text-body-secondary flex-grow-1" :title="genPath" data-testid="generate-scope-folder"><code :title="genPath" data-testid="pod-outputs-generate-scope-path">{{ genPathShort }}</code></div>
        <BButton size="sm" variant="outline-secondary" class="py-0 flex-shrink-0" data-testid="pod-outputs-generate-scope-copy" @click="copyGenPath">{{ genCopied ? $t('outputs.generate.copied') : $t('outputs.generate.copy') }}</BButton>
      </div>
      <div v-else-if="genMore && genFolders.length" class="mt-1" data-testid="pod-outputs-generate-scope-covers">
        <div class="gen-scope-list text-body-secondary" data-testid="generate-scope-list">
          <div v-for="f in genFolders" :key="f" class="gen-scope-row font-monospace" :title="f" data-testid="generate-scope-folder">{{ f }}</div>
        </div>
      </div>
      <div v-if="runningScope && runningScope !== genScopeLabel" class="text-warning" data-testid="pod-outputs-generate-scope-running">{{ $t('outputs.generate.running', { scope: runningScope }) }}</div>
    </BAlert>
    <div data-testid="pod-outputs-generate-tabs">
    <!-- two plain tabs: both panels stay mounted (only hidden), so nothing typed, ticked or loading is ever rebuilt by switching -->
    <ul class="nav nav-tabs mb-2" role="tablist">
      <li class="nav-item" role="presentation"><button type="button" class="nav-link" :class="{ active: genTab === 0 }" role="tab" :aria-selected="genTab === 0 ? 'true' : 'false'" data-testid="pod-outputs-tab-previews-button" @click="genTab = 0">{{ $t('outputs.generate.tabPreviews') }}</button></li>
      <li class="nav-item" role="presentation"><button type="button" class="nav-link" :class="{ active: genTab === 1 }" role="tab" :aria-selected="genTab === 1 ? 'true' : 'false'" data-testid="pod-outputs-tab-render-button" @click="genTab = 1">{{ $t('outputs.generate.tabRender') }}</button></li>
    </ul>
      <div v-show="genTab === 0" role="tabpanel" data-testid="pod-outputs-tab-previews">
      <div class="border rounded p-2 mb-2">
        <div class="d-flex gap-2 mb-2" role="group" :aria-label="$t('outputs.frames.modeLabel')" data-testid="pod-outputs-preview-mode" :data-mode="fpState.mode">
          <BButton size="sm" :variant="fpState.mode === 'sequence' ? 'primary' : 'outline-secondary'" :aria-pressed="fpState.mode === 'sequence' ? 'true' : 'false'" :disabled="batchRunning || jobRunning()" data-testid="pod-outputs-mode-sequence" @click="setMode('sequence')">{{ $t('outputs.frames.modeSequence') }}</BButton>
          <BButton size="sm" :variant="fpState.mode === 'frame' ? 'primary' : 'outline-secondary'" :aria-pressed="fpState.mode === 'frame' ? 'true' : 'false'" :disabled="batchRunning || jobRunning()" data-testid="pod-outputs-mode-frame" @click="setMode('frame')">{{ $t('outputs.frames.modeFrame') }}</BButton>
        </div>
        <div class="fw-semibold" data-testid="pod-outputs-previews-option">{{ $t(fpState.mode === 'frame' ? 'outputs.frames.loadAllOption' : 'outputs.dpx.loadAllOption') }}</div>
        <div class="small text-body-secondary mb-2" data-testid="pod-outputs-previews-note">{{ $t(fpState.mode === 'frame' ? 'outputs.frames.loadAllTitle' : 'outputs.dpx.loadAllTitle') }}</div>
        <label class="d-flex align-items-center gap-2 small mb-1" :title="$t('outputs.skipPreviewsHelp')"><input v-model="skipExisting" type="checkbox" class="form-check-input mt-0" :disabled="batchRunning" data-testid="pod-outputs-previews-skip-existing" />{{ $t('outputs.skipExisting') }}</label>
        <div v-if="!skipExisting" class="small text-warning mb-1" data-testid="pod-outputs-previews-regenerate-help">{{ $t('outputs.regenerateHelp') }}</div>
        <div class="small mb-2 d-flex align-items-center gap-1" data-testid="pod-outputs-previews-counts" :data-final="(fpState.mode === 'frame' ? frameCountsFinal : countsFinal) ? 'true' : 'false'" :data-mode="fpState.mode"><BSpinner v-if="fpState.mode === 'frame' ? (!frameCountsFinal || jobRunning()) : (!countsFinal || batchRunning)" small data-testid="generate-counts-loading" />{{ fpState.mode === 'frame' ? frameCountsLine : countsLine }}</div>
        <div v-if="fpState.mode === 'frame' && jobRunning()" class="mb-2"><BProgress :value="jobDone()" :max="Math.max(1, fpState.job.total || 1)" animated striped height="0.6rem" :data-percent="Math.round((jobDone() / Math.max(1, fpState.job.total || 1)) * 100)" data-testid="pod-outputs-frames-progress" /></div>
        <div v-if="fpState.mode === 'frame' && fpState.error" class="small text-warning mb-2" data-testid="pod-outputs-frames-error">{{ fpState.error }}</div>
        <div v-if="fpState.mode === 'sequence' && batchRunning" class="mb-2"><BProgress :value="batchDone" :max="Math.max(1, batchTotal)" animated striped height="0.6rem" :data-percent="Math.round((batchDone / Math.max(1, batchTotal)) * 100)" data-testid="pod-outputs-previews-progress" /></div>
        <div v-if="fpState.mode === 'frame' && fpState.needsPod" class="small text-warning mt-2" data-testid="pod-outputs-frames-needs-pod">
          <div class="fw-semibold">{{ $t('outputs.frames.needsPod') }}</div>
          <div v-if="!fpState.needsPod.stopped.length">{{ $t('outputs.frames.needsPodNone') }}</div>
          <div v-for="p in fpState.needsPod.stopped" :key="p.id" class="d-flex align-items-center gap-2 mt-1" data-testid="pod-outputs-needs-pod-row"><span>{{ p.name }}</span><BButton variant="outline-warning" size="sm" data-testid="pod-outputs-resume-pod" @click="resumeForPreviews(p)">{{ $t('outputs.frames.resumePod') }}</BButton></div>
        </div>
        <div v-if="fpState.mode === 'frame'" class="d-flex gap-2 align-items-center" data-testid="pod-outputs-frame-actions">
          <BButton variant="primary" size="sm" :disabled="!podRunning || jobRunning() || !frameCountsFinal || frameTodo === 0" :title="podRunning ? '' : $t('outputs.frames.podOff')" data-testid="pod-outputs-load-frame-previews" @click="generateFrames"><BSpinner v-if="jobRunning()" small class="me-1" />{{ jobRunning() ? $t('outputs.frames.generating', { done: jobDone().toLocaleString(), total: (fpState.job.total || 0).toLocaleString() }) : $t(skipExisting ? 'outputs.frames.loadAll' : 'outputs.frames.regenerateAll', { n: frameTodo.toLocaleString() }) }}</BButton>
          <BButton v-if="jobRunning()" variant="outline-warning" size="sm" data-testid="pod-outputs-stop-frame-previews" @click="stopJob()"><i class="fa-solid fa-stop me-1"></i>{{ $t('outputs.dpx.stopGenerate') }}</BButton>
          <BButton v-if="canRelaunch()" variant="outline-primary" size="sm" :title="$t('outputs.frames.relaunchTitle')" data-testid="pod-outputs-relaunch-frame-previews" @click="relaunchJob()"><i class="fa-solid fa-rotate-right me-1"></i>{{ $t('outputs.frames.relaunch') }}</BButton>
          <BButton v-if="fpState.job && !jobRunning()" variant="outline-secondary" size="sm" :title="$t('outputs.frames.removeTitle')" data-testid="pod-outputs-remove-frame-job" @click="removeJob()">{{ $t('outputs.frames.remove') }}</BButton>
          <span v-if="frameFailedCount" class="small text-warning" data-testid="pod-outputs-frames-failed">{{ $t('outputs.frames.failedFrames', { n: frameFailedCount.toLocaleString() }) }}</span>
        </div>
        <div v-else class="d-flex gap-2 align-items-center">
          <BButton variant="primary" size="sm" :disabled="batchRunning || genProbing || genTodo === 0" data-testid="pod-outputs-load-previews" @click="generateAll"><BSpinner v-if="batchRunning" small class="me-1" />{{ batchRunning ? $t('outputs.dpx.generating', { done: batchDone, total: batchTotal }) : $t(skipExisting ? 'outputs.dpx.loadAll' : 'outputs.regenerateAll', { n: genTodo }) }}</BButton>
          <BButton v-if="batchRunning" variant="outline-warning" size="sm" data-testid="pod-outputs-stop-previews" @click="stopGenerate"><i class="fa-solid fa-stop me-1"></i>{{ $t('outputs.dpx.stopGenerate') }}</BButton>
          <span v-if="genCounts.failed" class="small text-warning">{{ $t('outputs.dpx.generatingFailed', { n: genCounts.failed }) }}</span>
        </div>
      </div>
      <div class="d-flex justify-content-end">
        <BButton variant="outline-secondary" size="sm" data-testid="pod-outputs-clear-previews" v-tip="$t('outputs.dpx.tipClear', { n: cachedCount })" @click="clearPreviews"><i class="fa-regular fa-trash-can me-1"></i>{{ $t('outputs.dpx.clearCache') }}</BButton>
      </div>
      </div>
      <div v-show="genTab === 1" role="tabpanel" data-testid="pod-outputs-tab-render">
      <RenderSequences v-model:skip-existing="skipExisting" :pod="pod" :items="genItems" :thumbs="genThumbs" :scope="volumeId || pod.id" :volume-name="volumeName" :skipped="genSkipped" :scope-label="genScopeLabel" @play="previewsOpen = false" @publish="publishOpen = true" />
      </div>
    </div>
  </BModal>
  <DeliveryPrepare v-if="deliveryOpen" :items="genItems" :pod="pod" @close="deliveryOpen = false" @publish="deliveryOpen = false; publishOpen = true" />
  <PublishModal v-if="publishOpen" :preselect="vol.prefix ? [] : publishPreselect" :volume-dir="vol.prefix" :volume-name="volumeName || ''" @close="publishOpen = false" @queued="goToQueue" />
</template>

<script setup>
import { useImportsStore } from '../stores/imports'
import { eyeView } from '../utils/eyeview'
import { useLayouts } from '../utils/outputlayouts'
/** PodOutputsModal: every file the pod's finished runs produced (from ComfyUI's history), run by run, in the reusable OutputsGallery (viewer, download). With a network volume it also browses the volume's comfy-shared/output/ by folder over RunPod's S3 API, no pod needed (docs/ADR-045). */
import DownloadPanel from './DownloadPanel.vue'
import { useConfirmStore } from '../stores/confirm'
import { outputItems, outputPlace } from '../utils/shareddir'
import { computed, onBeforeUnmount, onMounted, provide, reactive, ref, shallowRef, watch, watchEffect } from 'vue'
import { mergeChunkRuns, frameUnions } from '../utils/chunkruns'
import { mergeElementRuns, normalizeRuns } from '../utils/outputlayouts'
import OutputsGallery from './OutputsGallery.vue'
import { storageAPI } from '../api/storage'
import { localOutputsAPI } from '../api/localoutputs'
import { useVolumesStore } from '../stores/volumes'
import { fpState, setMode, startJob, stopJob, refreshListing, jobRunning, jobDone, canRelaunch, relaunchJob, removeJob } from '../utils/framejob'
import { usePodsStore } from '../stores/pods'
import RenderSequences from './RenderSequences.vue'
import { failuresAPI } from '../api/failures'
import PublishModal from './PublishModal.vue'
import DeliveryPrepare from './DeliveryPrepare.vue'
import { usePublishStore } from '../stores/publish'
import { useAutopublishStore } from '../stores/autopublish'
import { useMountsStore } from '../stores/mounts'
import { localPath } from '../utils/publish'
import { core } from '../api/bridge'
import { historyAPI } from '../api/history'
import { useUiStore } from '../stores/ui'
import { PAGE_SIZES, runPaging, pageOfRuns, resetRunPage } from '../utils/runpaging'
import { groupView, setShowIncomplete } from '../utils/dpxcollapse'
import { runContent, tileName } from '../utils/incomplete'
import { ensureMatch, expectedFramesOf } from '../utils/edlexpect'
import { galleryTiles as tilesOf } from '../utils/outputs'
import { kindOf, viewUrl, galleryTiles, runName, runsForShot, runsForRound, inFolder, narrowToFolder, filterByName, volumeAsRuns, mergeWithVolume, s3Base, sizeText } from '../utils/outputs'
import { errorText } from '../stores/toast'
import { sharedImages } from '../utils/imgcache'
import { sharedThumbs, thumbTimeouts, withTimeout, thumbKey, appReader, createLimiter } from '../utils/thumbs'
import { t } from '../i18n'
import { usePreviewsStore } from '../stores/previews'
import { previewBus } from '../utils/thumbsBus'
import { clearColourCache } from '../utils/ocio'
import { useRendersStore } from '../stores/renders'
import { sequenceItems, sequenceItem, isActive } from '../utils/renders'
const folderOf = (p) => p.split('/').slice(0, -1).join('/')
/** `base`: the web address files are served from (this pod, or another running pod on its volume); '' when none runs: the files are then read from the volume over S3 when its keys are set, else only listed. */
const props = defineProps({ pod: { type: Object, required: true }, /** opened from a stack card: start at the group's folder (the pod's round), not in the pod's own shot folder */ group: { type: Boolean, default: false }, runs: { type: Array, default: () => [] }, base: { type: String, default: '' }, volumeName: { type: String, default: '' }, volumeId: { type: String, default: '' } })

const srcVol = ref('')   // another network volume chosen as the Source ('' = this pod's volume)
const activeVolumeId = computed(() => srcVol.value || props.volumeId)
const LOCAL = '__local'   // srcStorage's value for this PC's output folder
const srcStorage = ref('')   // a storage adapter (or LOCAL) chosen as the Source: browsed one folder at a time into the gallery
const stor = reactive({ prefix: '', folders: [], files: [], loading: false, error: '', truncated: false })
const volumesStore = useVolumesStore(), storages = ref([]), sourceText = ref('')
const storagesReady = ref(null)
onMounted(() => { storagesReady.value = storageAPI.list().then((r) => { storages.value = r.adapters }).catch(() => {}); if (!volumesStore.volumes.length) volumesStore.load() })
const storageBucket = computed(() => (srcStorage.value === LOCAL ? t('outputs.source_localRoot') : storages.value.find((x) => x.id === srcStorage.value)?.bucket || ''))
const storageCrumbs = computed(() => stor.prefix.split('/').filter(Boolean).map((name, i, a) => ({ name, prefix: a.slice(0, i + 1).join('/') + '/' })))
let storSeq = 0
async function goStorage(prefix) {
  const mine = ++storSeq; Object.assign(stor, { loading: true, error: '', deepLoading: false, deepError: '', deepTruncated: false })
  try {
    const r = srcStorage.value === LOCAL ? await localOutputsAPI.browse(prefix) : await storageAPI.browse(srcStorage.value, prefix)
    if (mine !== storSeq) return
    Object.assign(stor, { prefix: r.prefix ?? prefix, folders: r.folders, files: r.files, truncated: !!r.truncated })
    stor.loading = false
    if (r.folders.length && (srcStorage.value === LOCAL || prefix)) await loadBelow(mine, prefix)   // the top of a bucket is the whole bucket: not listed below
  } catch (e) { if (mine === storSeq) { stor.error = errorText(e); stor.folders = []; stor.files = [] } } finally { if (mine === storSeq) stor.loading = false }
}
/** The files of the folders below the open one, in one listing, shown grouped by folder. The folder buttons are already on screen while it runs. */
async function loadBelow(mine, prefix) {
  stor.deepLoading = true
  try {
    const r = srcStorage.value === LOCAL ? await localOutputsAPI.browse(prefix, true) : await storageAPI.browse(srcStorage.value, prefix, true)
    if (mine === storSeq && !r.folders.length) Object.assign(stor, { files: r.files, truncated: stor.truncated || !!r.truncated, deepTruncated: !!r.truncated })   // an answer with folders is a core that predates `recursive`
  } catch (e) { if (mine === storSeq) stor.deepError = errorText(e) } finally { if (mine === storSeq) stor.deepLoading = false }
}
/** One group for the open folder's own files and one for each folder below that has files (a file's name is its path below the open folder). */
const storageRuns = computed(() => {
  if (!srcStorage.value || !stor.files.length) return []
  const open = stor.prefix.replace(/\/$/, ''), groups = new Map()
  for (const f of stor.files) {
    const cut = f.name.lastIndexOf('/'), sub = cut < 0 ? open : `${stor.prefix}${f.name.slice(0, cut)}`
    if (!groups.has(sub)) groups.set(sub, [])
    groups.get(sub).push({ filename: f.name.slice(cut + 1), subfolder: sub, type: 'output', kind: kindOf(f.name), bytes: f.bytes, modified: f.modified })
  }
  return [...groups.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((sub) => ({ prompt_id: `storage:${srcStorage.value}:${sub || '.'}`, started_at: groups.get(sub).map((f) => f.modified).sort().pop() || null,
    duration_s: null, workflow: '', guess: '', saved: false, source: srcStorage.value === LOCAL ? 'local' : 'storage', folder: sub, files: groups.get(sub) }))
})
function useStorage(id, prefix = '') {
  srcStorage.value = id; srcVol.value = ''; sourceFilter.value = id === LOCAL ? 'local' : 'storage'
  Object.assign(stor, { prefix: '', folders: [], files: [], error: '', truncated: false })
  goStorage(prefix)
}
// The pod's round has no folder on the volume (a cleanup after copying it to a storage): look for its copy in the storages (their keys are the paths below output/) and open it, with a badge. Looked up once per window; later it is the button.
const storageCopy = ref(null)   // { id, name, bucket, prefix }: where the round's folder was found outside the volume
const storageLook = ref('')   // '' not looked yet, 'looking', 'found', 'none' (looked, nothing there), 'nostorage' (none is set up to look in)
const storageChecked = ref('')   // the names of the storages that were looked in
const fromStorage = ref(null)   // set once the window opened that copy by itself: the badge
let storageLooked = false
async function findStorageCopy() {
  const round = (props.pod.round || '').trim()
  if (!round || storageLooked) return
  storageLooked = true; storageLook.value = 'looking'
  await storagesReady.value
  const cands = storages.value.filter((x) => x.ready && x.kind !== 'publish' && x.kind !== 'panama').sort((a, b) => Number(!!b.default) - Number(!!a.default))
  storageChecked.value = cands.map((x) => x.name).join(', ')
  for (const x of cands) {
    try {
      const r = await storageAPI.browse(x.id, `${round}/`)
      if (r.folders.length || r.files.length) { storageCopy.value = { id: x.id, name: x.name, bucket: x.bucket, prefix: r.prefix || `${round}/` }; break }
    } catch { /* this storage cannot say (no keys, no answer): the next one */ }
  }
  storageLook.value = storageCopy.value ? 'found' : cands.length ? 'none' : 'nostorage'
  if (storageCopy.value && roundMissing.value && !srcStorage.value && !srcVol.value && sourceFilter.value === 'all') openStorageCopy()
}
function openStorageCopy() {
  const c = storageCopy.value; if (!c) return
  useStorage(c.id, c.prefix); fromStorage.value = c
}
// ----- Save To ComfyUI-Shared (DownloadPanel): from a storage, or the network volume over its S3 API; This PC's files are already here -----
const dl = ref(null)
let asked = 0
const saveOutput = ref(false)
onMounted(async () => { saveOutput.value = (await outputPlace(props.pod?.id)).custom })
const canSave = computed(() => (srcStorage.value ? srcStorage.value !== LOCAL : !!activeVolumeId.value && s3ok.value))
const saveSource = () => (srcStorage.value ? { source: { type: 'storage', storage_id: srcStorage.value }, base: '' } : { source: { type: 'volume', volume_id: activeVolumeId.value }, base: 'comfy-shared/output' })
async function saveFiles(files, label) {
  dl.value = null
  const items = outputItems(files, { ...saveSource(), out: (await outputPlace(props.pod?.id)).dir })
  if (items.length) dl.value = { key: ++asked, label, items }
}
async function saveFolder() {
  dl.value = null
  const { dir } = await outputPlace(props.pod?.id), prefix = stor.prefix
  dl.value = { key: ++asked, label: prefix || storageBucket.value, items: [{ source: saveSource().source, prefix, dest: dir ? `${dir}/${prefix}`.replace(/\/$/, '') : '' }] }
}
const emit = defineEmits(['close', 'refresh'])
const deliveryOpen = ref(false)
const confirm = useConfirmStore()
const ui = useUiStore(), mountsStore = useMountsStore(), podsStore = usePodsStore()
const canZip = !!core?.files?.downloadZip, zipping = ref(false)
// The pod's Shot (the card's field) narrows the list to that shot's runs; "All Shots", or no shot, shows every run. A checkbox turns it off.
const shot = computed(() => (!props.group && props.pod.shot && props.pod.shot !== 'All Shots' ? props.pod.shot : ''))
const onlyShot = ref(true)
// The folder chosen in the volume browser narrows the pod's own and the saved runs too (Lucas: 'an option to view all or just in the folder selection'): scope 'folder' keeps the runs with files in it, 'all' shows every run of the pod and the volume folder listed.
const scope = ref((typeof window !== 'undefined' && window.__e2eOutputsScope) || (ui.openFolder ? 'folder' : props.pod.round ? 'round' : 'all'))   // ADR-082: a pod with a round opens on This Round   // All Outputs, unless a folder was opened from elsewhere   // (a browser test seam starts in the folder scope)  // All outputs is the starting scope (the whole tree, one listing); 'Just in the folder I pick' is one click away, from the cache
const inScope = (rs) => ((scope.value === 'folder' || scope.value === 'round') && vol.prefix ? rs.map((r) => narrowToFolder(r, vol.prefix)).filter((r) => r.files.length) : rs)
const baseRuns = computed(() => (scope.value === 'round' ? runsForRound(props.runs, props.pod.round) : props.runs))   // ADR-082; the shot narrows below, so what it hides is counted
const shotRuns = computed(() => (!shot.value || !onlyShot.value ? baseRuns.value : scope.value === 'round' ? runsForRound(props.runs, props.pod.round, shot.value) : runsForShot(baseRuns.value, shot.value)))
const shown = computed(() => inScope(shotRuns.value))
const hidden = computed(() => baseRuns.value.length - shotRuns.value.length)
const hiddenByFolder = computed(() => shotRuns.value.length - shown.value.length)
const fileCount = (rs) => rs.reduce((n, r) => n + (r.files || []).length, 0)

// The volume source: one prefix at a time (the whole tree takes minutes to list), starting in the pod's shot folder when there is one.
const imports = useImportsStore()
const vol = reactive({ info: {}, failed: false, restart: false, loaded: false, loading: false, ok: false, reason: '', keysMissing: false, runs: [], folders: [], prefix: '', capped: false, total: 0, shownCount: 0, note: '', partialWhy: '', streaming: false })
let seq = 0
const roundRoot = ref(null)   // null: not looked up yet; '': the volume has no folder for the pod's round; else its prefix (ADR-082)
const roundMissing = computed(() => scope.value === 'round' && roundRoot.value === '')
const VIEW_KEYS = ['ok', 'reason', 'keysMissing', 'runs', 'folders', 'info', 'capped', 'total', 'shownCount', 'note', 'partialWhy']
const snapOf = (a, prefix) => {
  const st = (a.sources || []).find((x) => x.id === 'volume-s3') || { ok: false, reason: '' }, runs = volumeAsRuns(a.runs)
  return { ok: !!st.ok, reason: st.reason || '', keysMissing: !st.ok && /S3_ACCESS_KEY|S3 keys/.test(st.reason || ''), runs, folders: a.folders || [], info: a.folder_info || {}, capped: !!a.capped, total: a.total || 0, shownCount: runs.reduce((n, r) => n + r.files.length, 0), note: prefix === undefined ? a.start_note || '' : '', partialWhy: a.partial ? a.partial_reason || 'The listing of this folder is not complete' : '', prefix: a.prefix || '' }
}
/** Two listings are kept while the window is open and swapped instantly: the one-folder listing (folderSnap, one per prefix in folderCache) and the whole tree (allSnap, `all: true`). `vol` is the one on screen. */
const folderSnap = shallowRef(null), allSnap = shallowRef(null), folderCache = new Map()
const showSnap = (sn) => { for (const k of VIEW_KEYS) vol[k] = sn[k] }
const allActive = computed(() => scope.value === 'all' && !!allSnap.value)
const allMode = computed(() => scope.value === 'all' && !volAll.unsupported)   // in All outputs the folder listing never fills the view (it only teaches the pre-selected folder)
const applyOk = (sn) => { vol.ok = sn.ok; vol.reason = sn.reason; vol.keysMissing = sn.keysMissing }
const FOLDER_POLL_MS = 600
let folderJobId = ''
const stopFolderJob = () => { if (folderJobId) historyAPI.outputsCancel?.(folderJobId)?.catch?.(() => {}); folderJobId = '' }
async function loadVolume(prefix, fresh = false) {
  if (!activeVolumeId.value) return
  const mine = ++seq
  stopFolderJob()   // a newer folder replaces the one still listing
  vol.loading = true; vol.streaming = false
  try {
    vol.failed = false; vol.restart = false
    const ctx = { pod_id: props.pod.id, volume_id: activeVolumeId.value, shot: shot.value, round: props.pod.round || '' }, limit = thumbTimeouts().list
    let a = await withTimeout(historyAPI.listOutputs(ctx, { source: 'volume-s3', ...(prefix === undefined ? {} : { prefix }), fresh, job: true }), limit, 'The volume listing')   // never an endless spinner: a hung call ends in a visible error
    if (a?.job_id) {
      // The core lists a folder as a job: its own level first, then the files below it as RunPod's S3 prints them. What has arrived is shown at once, under the spinner, until the job is done.
      const id = folderJobId = a.job_id, t0 = Date.now()
      for (;;) {
        if (mine !== seq) return
        if (Date.now() - t0 > limit) { stopFolderJob(); throw new Error(`The volume listing did not answer in ${Math.round(limit / 1000)} s`) }
        let st
        try { st = await historyAPI.outputsStatus(id) } catch { st = null }
        if (mine !== seq) return
        if (st) {
          if (st.state === 'failed') throw new Error(st.error || 'The volume listing failed')
          if (st.state === 'cancelled') return
          if (st.state === 'done') { a = st.result; break }
          if (st.partial_result) { const sn = snapOf(st.partial_result, prefix); folderSnap.value = sn; vol.prefix = sn.prefix; vol.streaming = true; if (allMode.value) applyOk(sn); else showSnap(sn) }
        }
        await new Promise((r) => setTimeout(r, FOLDER_POLL_MS))
      }
      if (folderJobId === id) folderJobId = ''
    }
    if (mine !== seq) return
    const sn = snapOf(a, prefix)
    folderSnap.value = sn; folderCache.set(sn.prefix, sn); vol.prefix = sn.prefix
    if (prefix === undefined && props.pod.round) {
      roundRoot.value = /pod's round/.test(a.start_note || '') ? sn.prefix : ''   // ADR-082: where the core found the round ('' = no folder for it on the volume yet)
      // no folder for the round: stay on This Round (it says so, over the volume's top level); the listing of every folder runs only when the person picks All Outputs
      if (roundRoot.value === '') findStorageCopy()
    }
    if (allMode.value) applyOk(sn); else showSnap(sn)
  } catch (e) { if (mine === seq) { vol.ok = false; vol.failed = true; vol.partialWhy = ''; vol.runs = []; vol.folders = []; vol.reason = errorText(e); vol.restart = /no core call/i.test(vol.reason); vol.keysMissing = !vol.restart && /S3_ACCESS_KEY|S3 keys/.test(vol.reason) } } finally { if (mine === seq) { vol.loading = false; vol.streaming = false; vol.loaded = true } }
}
// All outputs (docs/ADR-051): the whole comfy-shared/output/ tree in ONE recursive listing (`all: true`, as a job when the core runs it as one: progress and Stop), whatever folder the pod's shot pre-selected.
// Clicking All outputs always makes sure it is there: a fresh cached result is shown at once, a running listing is followed (never a second one), anything else (stopped, failed, timed out, older than 5 minutes) lists again.
const ALL_TIMEOUT_MS = 120_000, ALL_FRESH_MS = 5 * 60_000, ALL_POLL_MS = 700
const volAll = reactive({ running: false, filesSeen: 0, foldersSeen: 0, progress: false, error: '', stopped: false, unsupported: false, at: 0 })
let allRun = null, allJobId = '', allToken = 0
async function listAll() {
  const token = ++allToken, t0 = Date.now(), limit = (typeof window !== 'undefined' && window.__e2eAllTimeoutMs) || ALL_TIMEOUT_MS   // the seam lets a browser test wait 2 seconds instead of 2 minutes
  volAll.running = true; volAll.error = ''; volAll.stopped = false; volAll.filesSeen = 0; volAll.foldersSeen = 0; volAll.progress = false; allJobId = ''
  const ctx = { pod_id: props.pod.id, volume_id: activeVolumeId.value, shot: shot.value, round: props.pod.round || '' }
  const deadline = () => { if (Date.now() - t0 > limit) throw new Error(t('outputs.all.timeout')) }
  try {
    let a = await withTimeout(historyAPI.listOutputs(ctx, { source: 'volume-s3', all: true, job: true, fresh: true }), limit, 'The listing of every folder')
    if (a?.job_id) {
      allJobId = a.job_id
      for (;;) {
        if (token !== allToken) return
        deadline()
        let st
        try { st = await historyAPI.outputsStatus(allJobId) } catch { st = null }   // a core that cannot report progress: an indeterminate loader until it answers
        if (token !== allToken) return
        if (st) {
          if (st.progress_available !== false && st.files_seen != null) { volAll.progress = true; volAll.filesSeen = st.files_seen || 0; volAll.foldersSeen = st.folders_seen || 0 }
          if (st.state === 'failed') throw new Error(st.error || t('outputs.all.failed'))
          if (st.state === 'cancelled') return
          if (st.state === 'done') { a = st.result; break }
        }
        await new Promise((r) => setTimeout(r, ALL_POLL_MS))
      }
    }
    if (token !== allToken) return
    if (!a || a.all !== true) { volAll.unsupported = true; scope.value = 'folder'; if (folderSnap.value) showSnap(folderSnap.value); return }   // an older core answers the one-level listing: the folder scope, as before
    allSnap.value = snapOf(a, ''); volAll.at = Date.now()
    if (scope.value === 'all') showSnap(allSnap.value)
  } catch (e) { if (token === allToken) { volAll.error = errorText(e); if (folderSnap.value) showSnap(folderSnap.value) } } finally { if (token === allToken) { volAll.running = false; allRun = null } }
}
function ensureAll(force = false) {
  if (!activeVolumeId.value || volAll.unsupported) return allRun
  if (volAll.running && allRun) return allRun
  if (!force && allSnap.value && Date.now() - volAll.at < ALL_FRESH_MS) { showSnap(allSnap.value); volAll.error = ''; volAll.stopped = false; return null }
  allRun = listAll()
  return allRun
}
function stopAll() {
  allToken++; volAll.running = false; volAll.stopped = true; allRun = null
  if (allJobId) historyAPI.outputsCancel?.(allJobId)?.catch?.(() => {})
  if (folderSnap.value) showSnap(folderSnap.value)   // keeps what is loaded: the top level
}
let scopeTouched = false   // the user chose (a button, a folder): the window no longer changes the scope by itself
function setScope(v, auto = false) {
  if (!auto) scopeTouched = true
  scope.value = v
  if (v === 'all') { ensureAll(); return }
  if (v === 'round') { loadVolume(roundRoot.value === null ? undefined : roundRoot.value); return }   // ADR-082: back into the round's folder
  if (folderSnap.value) showSnap(folderSnap.value)   // the folder listing comes back from the cache at once
}
// The Outputs window opens at the output folder itself, unless the pod has a round selected (then the core starts in that round's shot folder)
onMounted(async () => {
  if (!mountsStore.config) { await mountsStore.load(); if (!hideTouched) { hideEmpty.value = mountsStore.config?.outputs?.hide_empty_folders !== false; hideTouched = false } if (!skipTouched) { skipExisting.value = mountsStore.config?.render?.skip_existing !== false; skipTouched = false } }
})
onMounted(async () => { try { await imports.loadAdapters(); useLayouts(imports.adapters) } catch { /* the built-in table stands in */ } })   // ADR-089: the eye folders come from the output adapters
eyeView.value = 'both'   // DPX Frame Outputs always opens on Both
onMounted(() => { sharedThumbs().reset(); previewBus.capped = 0; previewBus.loadAll = false; loadVolume(ui.openFolder || (props.pod.round || shot.value ? undefined : '')); if (scope.value === 'all') ensureAll() })   // the automatic preview cap starts again for each open
onBeforeUnmount(() => { allToken++; stopFolderJob(); if (!previewsStore.running) sharedThumbs().abortAll(); previewBus.capped = 0; previewBus.loadAll = false })   // a running batch is the app's job: closing the window does not stop it
/** The preview cache (IndexedDB): how many are kept, and a Clear that only means they are downloaded again. */
const cachedCount = ref(0)
const countCached = async () => { try { cachedCount.value = await sharedThumbs().count() } catch { cachedCount.value = 0 } }
onMounted(countCached)
watch(() => previewBus.cacheVer, countCached)
/** Sequences still without a preview (not yet made, waiting for a click, or failed): what "Generate all previews" will work through, a few at a time; one already in the cache is a hit and costs no download. */
const previewsOpen = ref(false)
/** Generation Errors (N): the Frame Previews job's error and failed frames (utils/framejob.js), the preview batch's failed sequences, and this pod's graph failures (failures.list). Nothing new is stored. */
const graphFails = ref([])
onMounted(async () => { try { const r = await failuresAPI.list(); graphFails.value = r.old ? [] : r.items } catch { graphFails.value = [] } })
const when = (v) => { const d = v ? new Date(v) : null; return !d || Number.isNaN(d.getTime()) ? '' : d.toLocaleString() }
/** "X is not a UI graph": a manifest or API twin that an older version queued as a graph. It produced nothing to fix, and the shot's real output is fine, so it is no Generation Error. */
const NOT_A_GRAPH = /is not a (UI )?graph/i
const genErrors = computed(() => {
  const out = [], j = fpState.job && fpState.job.pod_id === props.pod.id ? fpState.job : null
  if (j?.error) out.push({ id: `job|${j.id}`, kind: 'frames', what: j.current || j.items?.[0]?.src_dir || '', reason: j.error, time: when(j.finished_at || j.started_at) })
  for (const f of j?.failed || []) out.push({ id: `fr|${j.id}|${f.src_dir}|${f.frame}`, kind: 'frame', what: `${f.src_dir}/${f.frame}`, reason: f.reason, time: when(j.finished_at || j.started_at) })
  for (const [k, r] of Object.entries(previewsStore.results || {})) if (r?.status === 'error') out.push({ id: `pv|${k}`, kind: 'sequence', what: k.split('|').filter(Boolean).slice(1).join('/') || k, reason: r.reason || '', time: '' })
  for (const f of graphFails.value) if (f.pod_id === props.pod.id && !NOT_A_GRAPH.test(f.message || f.error || '')) out.push({ id: `gf|${f.id}`, kind: 'graph', what: [f.shot, f.graph].filter(Boolean).join(' / '), reason: f.message || f.error || '', time: when(f.time) })
  return out
})
// The batch is the app's job (stores/previews.js): it goes on when this window is closed and shows in the Queue's Generations.
const previewsStore = usePreviewsStore()
const batchRunning = computed(() => previewsStore.running)
const batchDone = computed(() => previewsStore.batch?.done || 0)
const batchTotal = computed(() => previewsStore.batch?.total || 0)
/** What this window generates for (docs/ADR-051): "This folder" (the volume folder that is open: the runs' files in it or inside it, the same rule as the Outputs window's folder scope) or "All outputs" (every run and folder loaded here).
 * It is this window's own choice (it follows the Outputs window's toggle until chosen) and never changes that toggle; the preview batch and the render plan are for exactly these sequences. */
/** What the window generates for: what the Outputs window has selected (the open folder, or All outputs). No second choice to make; the banner above says which. */
const genEffective = computed(() => ((scope.value === 'folder' || scope.value === 'round') && vol.prefix ? 'folder' : 'all'))
const runsFor = (which) => (which === 'folder' && vol.prefix ? mergeWithVolume(shotRuns.value.map((r) => narrowToFolder(r, vol.prefix)).filter((r) => r.files.length), folderSnap.value?.runs || vol.runs) : mergeWithVolume(shotRuns.value, which === 'all' && allSnap.value ? allSnap.value.runs : folderSnap.value?.runs || vol.runs))
const genRuns = computed(() => runsFor(genEffective.value))
const dpxTiles = (runs) => runs.flatMap((r) => galleryTiles(r.files).filter((tl) => tl.kind === 'dpx'))
const statsOf = (runs) => { const seen = new Set(); let frames = 0; for (const tl of dpxTiles(runs)) { const k = `${tl.file.subfolder}/${tl.key}`; if (seen.has(k)) continue; seen.add(k); frames += tl.frames.length } return { n: seen.size, frames } }
const genStats = computed(() => statsOf(genRuns.value))
const genCountAll = computed(() => statsOf(runsFor('all')).n), genCountFolder = computed(() => (vol.prefix ? statsOf(runsFor('folder')).n : 0))
const countText = (n) => t(n === 1 ? 'outputs.generate.countOne' : 'outputs.generate.countMany', { n })
const genEmpty = computed(() => genStats.value.n === 0)
const genPath = computed(() => `output/${vol.prefix}`)
const genPathShort = computed(() => { const p = genPath.value; return p.length <= 60 ? p : `${p.slice(0, 28)}…${p.slice(-28)}` })   // a long path keeps its start and its end; the full path is the tooltip and what Copy puts on the clipboard
const genCopied = ref(false)
async function copyGenPath() { try { await navigator.clipboard.writeText(genPath.value); genCopied.value = true; setTimeout(() => (genCopied.value = false), 2000) } catch { genCopied.value = false } }
const genFolders = computed(() => [...new Set(dpxTiles(genRuns.value).map((tl) => `output/${tl.file.subfolder || ''}`.replace(/\/$/, '')))].sort())
const genTab = ref(0)   // the tabs of the Generate window: 0 Previews (it opens here), 1 Render Sequences
const genMore = ref(false)   // the covered folders start collapsed
const genScopeLabel = computed(() => (genEffective.value === 'folder' ? t('outputs.generate.scopeIn', { path: genPath.value }) : t('outputs.generate.scopeAll')))
/** The scope a job started here is using, when it differs from the radio. */
const runningScope = computed(() => (previewsStore.running ? previewsStore.batch.scope : renderJob.value ? renders.scopes[renderJob.value.job_id] || '' : ''))
// Render sequences: the in-scope sequences
const genTiles = computed(() => genRuns.value.flatMap((r) => galleryTiles(r.files)))
const genSeqs = computed(() => sequenceItems(genTiles.value))
const genItems = computed(() => genSeqs.value.items), genSkipped = computed(() => genSeqs.value.skipped)
/** `${dir}/${name}` -> the DPX tile of that sequence and the base URL its first frame is read from (the Generate rows show it as a preview). */
const genThumbs = computed(() => { const m = {}; for (const r of genRuns.value) { const base = baseFor(r); for (const tl of galleryTiles(r.files)) { const it = sequenceItem(tl); if (!it) continue; const k = `${it.dir}/${it.name}`; if (!m[k] || (!m[k].base && base)) m[k] = { tile: tl, base } } } return m })
// The previews: one item per in-scope sequence; what is in the cache is looked up there (no download, no queue), so the counts are exact without a tile having been on screen.
const previewItems = computed(() => {
  const items = [], seen = new Set()
  for (const r of genRuns.value) {
    const base = baseFor(r)
    if (!base) continue
    for (const tl of galleryTiles(r.files)) {
      if (tl.kind !== 'dpx') continue
      const first = tl.frames[0], key = thumbKey(activeVolumeId.value || props.pod.id || base, first)
      if (seen.has(key)) continue
      seen.add(key); items.push({ key, name: tl.name || first.filename, job: { url: viewUrl(base, first), fallback: appReader(core), bytes: first.bytes ?? null, modified: first.modified ?? null } })
    }
  }
  return items
})
const probeMap = reactive({}), probeLimit = createLimiter(8)   // thumb key -> 'ready' (cached) | 'none'
let probeGen = 0
async function probe(items, force = false) {
  const gen = probeGen
  await Promise.all(items.filter((i) => force || probeMap[i.key] === undefined).map((i) => probeLimit(async () => { const r = await sharedThumbs().peek(i.key, i.job); if (gen === probeGen) probeMap[i.key] = r.status === 'none' ? 'none' : 'ready' })))
}
watch(() => previewBus.cacheVer, () => probe(previewItems.value.filter((i) => probeMap[i.key] !== 'ready'), true))   // a preview made in this session counts at once
const genProbing = computed(() => previewItems.value.some((i) => probeMap[i.key] === undefined))
/** ready = cached or produced (an empty first frame counts), failed = the batch's errors, waiting = the rest. */
const genCounts = computed(() => {
  let ready = 0, failed = 0
  for (const i of previewItems.value) { const r = previewsStore.results[i.key]; if (probeMap[i.key] === 'ready' || ['ready', 'empty'].includes(r?.status)) ready++; else if (r?.status === 'error') failed++ }
  return { ready, failed, waiting: previewItems.value.length - ready - failed }
})
/** The numbers are final only when nothing is loading: the saved-preview probes, the Outputs listings (the folder one, the All outputs one) or a refresh. While a batch runs they are live and the spinner stays. */
const listingBusy = computed(() => vol.loading || volAll.running)
const countsFinal = computed(() => !genProbing.value && !listingBusy.value)
const countsLine = computed(() => { const ph = t('outputs.generate.checkingShort'); return countsFinal.value ? t('outputs.dpx.previewCounts', { ready: genCounts.value.ready, waiting: genCounts.value.waiting, failed: genCounts.value.failed }) : t('outputs.dpx.previewCounts', { ready: ph, waiting: ph, failed: ph }) })
let skipTouched = false
const skipExisting = ref(mountsStore.config?.render?.skip_existing !== false)   // the Default Configuration's starting value until the plan brings the pod's own; per-run changes are never saved
watch(skipExisting, () => { skipTouched = true })   // per Generate window: ticked leaves what exists alone (previews and renders), unticked regenerates it
const genTodo = computed(() => (skipExisting.value ? genCounts.value.waiting + genCounts.value.failed : previewItems.value.length))
async function generateAll() {
  await probe(previewItems.value)
  const todo = skipExisting.value ? previewItems.value.filter((i) => probeMap[i.key] !== 'ready' && !['ready', 'empty'].includes(previewsStore.results[i.key]?.status)) : [...previewItems.value]   // ticked: a cached one is never asked for again; unticked: every one is read again and replaces its saved preview
  previewsStore.start(todo, props.pod.name, genScopeLabel.value, !skipExisting.value, props.pod.id)
}
function stopGenerate() { previewsStore.stop() }
// Frame Previews mode: ONE pod job writes a small JPEG per frame for every in-scope sequence (utils/framejob.js); nothing large is read to this PC. The counts are frames, from one listing of the pod.
const podRunning = computed(() => props.pod.status === 'running')
const frameSeqs = computed(() => {
  const seen = new Map()
  for (const tl of dpxTiles(genRuns.value)) { const src = tl.file.subfolder || ''; if (!seen.has(src)) seen.set(src, { src_dir: src, frames: tl.frames.length, stem: (tl.frames[0]?.filename || '').replace(/\.\d+\.dpx$/i, '') }) }
  return [...seen.values()]
})
const frameTotal = computed(() => frameSeqs.value.reduce((n, q) => n + q.frames, 0))
const frameReady = computed(() => frameSeqs.value.reduce((n, q) => n + Math.min(fpState.listing[q.src_dir]?.count || 0, q.frames), 0))
const frameFailedCount = computed(() => { const j = fpState.job; if (!j) return 0; const mine = new Set(frameSeqs.value.map((q) => q.src_dir)); return (j.failed || []).filter((f) => mine.has(f.src_dir)).length })
const frameWaiting = computed(() => Math.max(0, frameTotal.value - frameReady.value - frameFailedCount.value))
const frameListing = ref(false)
const frameCountsFinal = computed(() => !listingBusy.value && !frameListing.value && (!podRunning.value || frameSeqs.value.every((q) => fpState.listing[q.src_dir])))
const frameCountsLine = computed(() => { const ph = t('outputs.generate.checkingShort'); const f = frameCountsFinal.value || !podRunning.value; return t('outputs.frames.counts', { ready: f ? frameReady.value.toLocaleString() : ph, waiting: f ? frameWaiting.value.toLocaleString() : ph, failed: f ? frameFailedCount.value.toLocaleString() : ph }) })
const frameTodo = computed(() => (skipExisting.value ? frameWaiting.value + frameFailedCount.value : frameTotal.value))
watch([() => fpState.mode, frameSeqs, podRunning, () => previewsOpen.value], async () => {
  if (fpState.mode !== 'frame' || !previewsOpen.value || !podRunning.value || !frameSeqs.value.length) return
  frameListing.value = true
  try { await refreshListing(props.pod.id, frameSeqs.value.map((q) => q.src_dir), false) } finally { frameListing.value = false }
}, { immediate: true })
/** Resume Pod: the existing resume (it bills), after a confirm; then Relaunch is clicked by the person. Relaunch itself never resumes a pod. */
async function resumeForPreviews(p) { if (!window.confirm(t('outputs.frames.resumeConfirm', { name: p.name }))) return; const r = await podsStore.resume(p.id); if (r?.ok) fpState.needsPod = null }
/** The folders of videos in scope: the same job makes each video's first-frame poster there (item kind 'posters', ffmpeg on the pod), so a video tile shows an image and loads no player until play is clicked. */
const videoDirs = computed(() => [...new Set(genRuns.value.flatMap((r) => r.files || []).filter((f) => f.kind === 'video' && f.type !== 'temp' && f.subfolder).map((f) => f.subfolder))])
function generateFrames() { startJob({ podId: props.pod.id, items: [...frameSeqs.value.map((q) => ({ src_dir: q.src_dir, frames: q.frames, stem: q.stem })), ...videoDirs.value.map((d) => ({ src_dir: d, kind: 'posters' }))], skipExisting: skipExisting.value }) }
async function clearPreviews() { if (!(await confirm.ask(t('outputs.dpx.clearConfirm', { n: cachedCount.value }), { okLabel: t('outputs.dpx.clearCache') }))) return; try { await sharedThumbs().clear(); await sharedImages().clear(); previewsStore.clearResults(); probeGen++; for (const k of Object.keys(probeMap)) delete probeMap[k]; previewBus.resetTick++; probe(previewItems.value) } finally { cachedCount.value = 0 } }
const volumeId_ = computed(() => props.volumeId)
const inRound = (prefix) => !!roundRoot.value && (prefix === roundRoot.value || String(prefix).startsWith(`${roundRoot.value}/`))
const go = (prefix) => {
  if (scope.value === 'round' && inRound(prefix)) return loadVolume(prefix)   // inside the round: stays This Round
  if (scope.value !== 'folder' && prefix === vol.prefix && folderSnap.value) { setScope('folder'); return Promise.resolve() }   // the folder shown is clicked: "just this folder", from the cached listing
  if (allActive.value || (scope.value === 'all' && volAll.running) || (scope.value === 'round' && !inRound(prefix))) setScope('folder'); return loadVolume(prefix)
}   // leaving the round's folder leaves This Round
/** Folders the volume says are empty (folder_info): greyed with (empty), and hidden by default. */
let hideTouched = false
const STEREO_KEY = 'outputs.showStereo'
const showStereo = ref((() => { try { return localStorage.getItem(STEREO_KEY) !== 'false' } catch { return true } })())   // remembered per viewer; ADR-058: the Overall / Left Eye / Right Eye slots of a sequence; off shows the sequences as before
watch(showStereo, (v) => { try { localStorage.setItem(STEREO_KEY, String(v)) } catch { /* storage blocked */ } })
const hideEmpty = ref(mountsStore.config?.outputs?.hide_empty_folders !== false)   // the Default Configuration's starting value (true when it has none); changes stay with this window
watch(hideEmpty, () => { hideTouched = true })
// This Round shows the round's own folders only (Lucas, 2026-12-07): a listing from anywhere else (the volume's top level, the round not found yet) offers none.
const roundFolders = computed(() => (scope.value === 'round' && !inRound(vol.prefix) ? [] : vol.folders))
const shownFolders = computed(() => (hideEmpty.value ? roundFolders.value.filter((f) => !vol.info[f]?.empty) : roundFolders.value))
const emptyHidden = computed(() => roundFolders.value.filter((f) => vol.info[f]?.empty).length)
const crumbs = computed(() => vol.prefix.split('/').filter(Boolean).map((name, i, a) => ({ name, prefix: a.slice(0, i + 1).join('/') })))
const s3ok = computed(() => vol.ok)
/** A publish was started: close this window and show its card in the Queue. */
function goToQueue(jobId) { publishOpen.value = false; ui.queueFocus = `publish:${jobId}`; ui.queueTab = 'publishing'; ui.queueOpen = true; emit('close') }
const openConfig = () => { ui.configFocus = 's3'; ui.configOpen = true; emit('close') }
const refresh = () => { clearColourCache(); emit('refresh'); loadVolume(folderSnap.value ? vol.prefix : undefined, true); if (scope.value === 'all') ensureAll(true) }

/** The runs shown: the pod's and the saved ones, and the volume's folder runs that are not already one of them. */
const nameFilter = ref('')
const sourceFilter = ref('all')   // 'all' | 'pod' | 'volume' | 'storage' | 'local': which source's runs the gallery shows
const volRuns = () => (allSnap.value ? allSnap.value.runs : vol.runs)
const bySource = (id) => (id === 'volume' ? volRuns() : srcVol.value ? [] : shown.value.filter((r) => (r.source || 'pod') === id))
const sourceOptions = computed(() => [
  { kind: 'local', group: 'runs', id: LOCAL, label: t('outputs.source_localNamed') },
  ...['all', 'pod', 'volume'].map((id) => {
    const n = id === 'all' ? 0 : bySource(id).length, name = t(`outputs.source_${id}`)
    if (id !== 'volume') return { kind: 'filter', group: 'runs', id, dim: id !== 'all' && !n, label: id === 'all' ? t('outputs.source_all') : `${name} (${n})` }
    // the volume's runs are leaf folders deep in the tree: the top level alone has none, so a 0 there is not a count; say what is known instead
    const note = volAll.running ? (volAll.progress ? t('outputs.source_listingFiles', { n: volAll.filesSeen.toLocaleString('en-US') }) : t('outputs.source_listing')) : allSnap.value ? String(n) : volAll.error ? t('outputs.source_listFailed') : n ? String(n) : vol.folders.length ? t('outputs.source_folders', { n: vol.folders.length }) : '0'
    return { kind: 'filter', group: 'runs', id, dim: !activeVolumeId.value || (note === '0'), label: `${name} (${note})` }
  }),
  ...volumesStore.volumes.filter((v) => v.id !== (srcVol.value || props.volumeId)).map((v) => ({ kind: 'volume', group: 'volumes', id: v.id, label: t('outputs.source_volumeNamed', { name: v.name, dc: v.datacenter }) })),
  ...(srcVol.value && props.volumeId ? [{ kind: 'thisvolume', group: 'volumes', id: props.volumeId, label: t('outputs.source_thisVolume', { name: props.volumeName || props.volumeId }) }] : []),
  ...storages.value.filter((x) => x.ready && x.id !== 'publish-s3').map((x) => ({ kind: 'storage', group: 'storages', id: x.id, label: t('outputs.source_storageNamed', { name: x.name, bucket: x.bucket }) })),
])
const volLabelOf = (id) => { const v = volumesStore.volumes.find((x) => x.id === id); return t('outputs.source_volumeNamed', { name: v?.name || id, dc: v?.datacenter || '' }) }
const currentLabel = computed(() => srcStorage.value === LOCAL ? t('outputs.source_localNamed') : srcStorage.value ? t('outputs.source_storageNamed', { name: storages.value.find((x) => x.id === srcStorage.value)?.name || srcStorage.value, bucket: storageBucket.value }) : srcVol.value ? volLabelOf(srcVol.value) : sourceOptions.value.find((o) => o.kind === 'filter' && o.id === sourceFilter.value)?.label || t('outputs.source_all'))
const sourceOpen = ref(false)
const sourceIsSet = computed(() => !!srcStorage.value || !!srcVol.value || sourceFilter.value !== 'all')
const shownSourceOptions = computed(() => { const q = sourceText.value.trim().toLowerCase(); return q ? sourceOptions.value.filter((o) => o.label.toLowerCase().includes(q)) : sourceOptions.value })
/** Another network volume (or back to this pod's) is the Source: its output files are listed over the S3 API into the gallery, the pod's own runs step aside. */
function useVolume(id) {
  srcStorage.value = ''; srcVol.value = id; sourceFilter.value = id ? 'volume' : 'all'
  allToken++; allRun = null; allSnap.value = null; folderSnap.value = null; folderCache.clear()
  Object.assign(volAll, { running: false, filesSeen: 0, foldersSeen: 0, progress: false, error: '', stopped: false, unsupported: false, at: 0 })
  Object.assign(vol, { runs: [], folders: [], info: {}, prefix: '', capped: false, total: 0, shownCount: 0, note: '', loaded: false, ok: false })
  loadVolume(undefined, true); if (scope.value === 'all') ensureAll(true)
}
function pickSource(o) {
  sourceText.value = ''; sourceOpen.value = false
  if (!o || o.dim) return
  if (o.kind === 'local') return useStorage(LOCAL)
  if (o.kind === 'filter') {
    srcStorage.value = ''; sourceFilter.value = o.id
    if (o.id === 'volume' && activeVolumeId.value && scope.value === 'all') setScope('folder')   // a big volume cannot be listed whole (hundreds of thousands of frames): its folders are opened one at a time
  } else if (o.kind === 'volume' || o.kind === 'thisvolume') useVolume(o.kind === 'volume' ? o.id : '')
  else useStorage(o.id)
}
const pickFirst = () => pickSource(shownSourceOptions.value[0])
const onSourceFocusOut = (e) => { if (!e.currentTarget.contains(e.relatedTarget)) { sourceOpen.value = false; sourceText.value = '' } }
/** Back to the default: All Sources (this pod's runs, its volume, everything together). */
function clearSource() {
  sourceText.value = ''; sourceOpen.value = false
  if (srcVol.value) useVolume('')   // back to this pod's volume (reloads its listing)
  srcStorage.value = ''; sourceFilter.value = 'all'
}
const listed = computed(() => (srcStorage.value ? storageRuns.value : srcVol.value ? vol.runs : sourceFilter.value === 'all' ? mergeWithVolume(normalizeRuns(shown.value), vol.runs) : sourceFilter.value === 'volume' ? vol.runs : bySource(sourceFilter.value)))
const merged = computed(() => (srcStorage.value ? listed.value : normalizeRuns(listed.value)))   // a storage's keys are left as they are in the bucket
/** The file-name filter narrows every run (pod, saved and volume) to the files that match, and drops the runs with none. */
const all = computed(() => (nameFilter.value.trim() ? visibleRuns.value.map((r) => filterByName(r, nameFilter.value)).filter((r) => r.files.length) : visibleRuns.value))
/** Incomplete sequences (short of the EDL's cut by the union of frames over every run listed, utils/incomplete.js) are hidden unless Show Incomplete is on, and counted apart; a run whose only visible content is incomplete sequences leaves the list (a muted "N hidden" says so). Display only: nothing is deleted or moved. */
const runContents = computed(() => new Map(chunked.value.map((r) => [r.prompt_id, runContent(r, frameUnionsMap.value, expectedFramesOf, groupView.showTemp)])))
const incompleteTotal = computed(() => [...runContents.value.values()].reduce((n, c) => n + c.incomplete, 0))
const hiddenRuns = computed(() => (groupView.showIncomplete ? 0 : [...runContents.value.values()].filter((c) => c.onlyIncomplete).length))
const visibleRuns = computed(() => (groupView.showIncomplete ? chunked.value : chunked.value.filter((r) => !runContents.value.get(r.prompt_id)?.onlyIncomplete)))
/** The chunk runs of one graph that write DPX into the same folders are ONE row (a probe plus its chunks, ADR-056): the union of their files, their total time, the chunks listed when asked. */
const chunked = computed(() => mergeElementRuns(mergeChunkRuns(merged.value)))
/** Every sequence's frame numbers over ALL the runs listed (not just the page, the filter or the row): the EDL frame check counts these, so a run holding only some chunks is not red. */
const frameUnionsMap = computed(() => frameUnions(merged.value))
provide('frameUnions', frameUnionsMap)
watchEffect(() => { for (const r of chunked.value) for (const t of tilesOf((r.files || []).filter((f) => f.type !== 'temp'))) if (t.kind === 'dpx') ensureMatch(tileName(t)) })   // the EDL's answer for every sequence in the window, once per clip name
const chunksOpen = reactive({})   // merged run (its prompt_id) -> whether its chunk runs are listed
/** The list of runs and folders is paged (Previous / Next, 25, 50 or 100 a page): only the current page renders galleries, previews or media. The page goes back to 1 when the scope, the folder, the name filter, the shot filter or Show Temp Files changes. */
const livePage = computed(() => pageOfRuns(all.value))
// Held while any viewer is open: the page, its runs and where each is served from stay as they were; the list catches up when the viewer closes
const viewers = ref(0)
const heldPage = shallowRef(null)
const runsPage = computed(() => heldPage.value?.page ?? livePage.value)
provide('viewerHold', () => {
  if (!viewers.value++) heldPage.value = { page: livePage.value, bases: new Map(livePage.value.rows.map((r) => [r.prompt_id, baseFor(r)])) }
  let done = false
  return () => { if (!done) { done = true; if (!--viewers.value) heldPage.value = null } }
})
const shownBase = (r) => heldPage.value?.bases.get(r.prompt_id) ?? baseFor(r)
// Preview images are fetched as many at once as there are elements on a page (the main process's pool; a browser run has no such pool)
watch(() => runPaging.size, (n) => { try { window.core?.previews?.setConcurrency?.(n) } catch { /* no bridge */ } }, { immediate: true })
watch([scope, () => vol.prefix, nameFilter, onlyShot, () => groupView.showTemp, () => runPaging.size], resetRunPage)
const matchCount = computed(() => fileCount(all.value))
/** Render sequences (docs/ADR-048): the DPX sequences this window lists (folder scope respected) are what the core renders; the proxies' state is asked in ONE batched call per open (and again when a job ends) for the tile badges and the viewer. */
const renders = useRendersStore()
const publishStore = usePublishStore(), publishOpen = ref(false), apStore = useAutopublishStore()
onMounted(() => { ui.openFolder = ''; publishStore.loadSettings(); apStore.loadReviews(); if (ui.openPublish) { ui.openPublish = false; publishOpen.value = true } })   // the Queue's Publishing section asks for the Publish window
watch(() => renders.finished, () => apStore.loadReviews())   // a render job ended: its review may exist now
/** The Publish window opens with the review and proxy files of the sequences listed here already ticked (the ones that are on this PC). */
const publishPreselect = computed(() => {
  const out = []
  for (const it of renderItems.value) {
    const d = renders.reviewFor(it), p = renders.proxyFor(it)
    if (d && d.exists_local) { const dir = localPath(d.file).replace(/[^/]*$/, ''); const mp4 = (d.files || []).filter((f) => /\.(mp4|mov)$/i.test(f.name)); if (mp4.length) out.push(...mp4.map((f) => `${dir}${f.name}`)); else out.push(localPath(d.file)) }
    else if (p && p.exists_local) out.push(`.proxies/${it.dir ? `${it.dir}/` : ''}${it.name}${p.width === 'source' || p.width == null ? '' : `_${p.width}`}.mp4`)
  }
  return [...new Set(out)]
})
const renderTiles = computed(() => all.value.flatMap((r) => galleryTiles(r.files)))
const renderSeqs = computed(() => sequenceItems(renderTiles.value))
const renderItems = computed(() => renderSeqs.value.items), renderSkipped = computed(() => renderSeqs.value.skipped)
const renderJob = computed(() => { const j = renders.jobForPod(props.pod.id); return isActive(j) ? j : null })
let proxyTimer = null
const proxySig = computed(() => renderItems.value.map((i) => `${i.dir}/${i.name}`).join('|'))
// a stereo shot's side-by-side video is asked for beside its eyes'
watch(proxySig, () => { clearTimeout(proxyTimer); proxyTimer = setTimeout(() => renders.loadProxies({ pod_id: props.pod.id, ...(props.volumeId ? { volume_id: props.volumeId } : {}), items: [...renderItems.value.map((i) => ({ dir: i.dir, name: i.name })), ...renderItems.value.filter((i) => i.bare && i.name.endsWith('_LEFT')).map((i) => ({ dir: i.dir, name: i.name.replace(/_LEFT$/, '_SBS') }))] }), 120) }, { immediate: true })
onMounted(() => renders.watch())
onBeforeUnmount(() => clearTimeout(proxyTimer))
/** Where a run's files are fetched from: a running pod's address when there is one, else the volume over S3 (its keys set), else nowhere (only listed). */
const baseFor = (r) => (srcStorage.value === LOCAL ? 'localfile://o' : srcStorage.value ? `s3file://storage.${srcStorage.value}` : srcVol.value ? (s3ok.value ? s3Base(srcVol.value) : '') : r.saved && r.pod_id && r.pod_id !== props.pod.id && (r.volume_id || props.volumeId) ? s3Base(r.volume_id || props.volumeId) : props.base || (s3ok.value ? s3Base(props.volumeId) : ''))
const anyBase = computed(() => !!props.base || s3ok.value)
const idOf = (r) => (r.source === 'volume' ? r.folder.split('/').pop().slice(-8).replace(/[^\w.-]/g, '_') : r.prompt_id.slice(0, 8))
/** Every run's files in one zip, a folder per run. */
async function zipAll() {
  zipping.value = true
  try { await core.files.downloadZip(all.value.flatMap((r) => r.files.map((f) => ({ url: viewUrl(baseFor(r), f, { web: true }), name: `${(runName(r) || (r.source === 'volume' ? r.folder.split('/').pop() : '') || String(r.started_at).replace(/[:T]/g, '-').slice(0, 19)).replace(/[^\w.-]+/g, '_')}-${idOf(r)}/${[f.subfolder, f.filename].filter(Boolean).join('/')}` }))), `${props.pod.name}-outputs.zip`) } catch (e) { alert(errorText(e)) } finally { zipping.value = false }
}
// the cache lookups start once everything above exists (the sequences, the addresses)
watch(previewItems, (its) => probe(its))
onMounted(() => probe(previewItems.value))
</script>

<style scoped>
.tipwrap { display: inline-block; }
.tipwrap > :disabled { pointer-events: none; }
.dl-sticky { position: sticky; top: 0; z-index: 5; background: var(--bs-modal-bg, #212529); }
.row-label { width: 3.5rem; flex: none; }   /* Source and Show labels share a width so their inputs start at the same left edge */
/* the Generate window's scope alert stays on screen while the body scrolls; its Bootstrap background is opaque */
/* a normal block at the top of the body (it scrolls away with the content); the folder list is at most five rows, then it scrolls inside its box */
.gen-scope-list { max-height: 6.6rem; overflow-y: auto; }
.gen-scope-row { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
</style>
