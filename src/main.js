import { PDFDocument, degrees } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import './style.css';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

const fileInput = document.querySelector('#file-input');
const folderInput = document.querySelector('#folder-input');
const dropzone = document.querySelector('#dropzone');
const folderPickRow = document.querySelector('#folder-pick-row');
const pickFolderButton = document.querySelector('#pick-folder');
const workspace = document.querySelector('.workspace');
const fileArea = document.querySelector('#file-area');
const mergeFilesSection = document.querySelector('#merge-files-section');
const mergeFileList = document.querySelector('#merge-file-list');
const pagesSectionHeading = document.querySelector('#pages-section-heading');
const fileList = document.querySelector('#file-list');
const fileCount = document.querySelector('#file-count');
const autoOrientButton = document.querySelector('#auto-orient');
const autoOrientLabel = document.querySelector('#auto-orient-label');
const clearFilesButton = document.querySelector('#clear-files');
const addMoreButton = document.querySelector('#add-more');
const addFolderButton = document.querySelector('#add-folder');
const addMoreLabel = document.querySelector('#add-more-label');
const createButton = document.querySelector('#create-pdf');
const actionLabel = document.querySelector('#action-label');
const statusMessage = document.querySelector('#status-message');
const toolTitle = document.querySelector('#tool-title');
const toolDescription = document.querySelector('#tool-description');
const dropTitle = document.querySelector('#drop-title');
const dropHint = document.querySelector('#drop-hint');
const fileTypes = document.querySelector('#file-types');
const panel = document.querySelector('#tool-panel');
const stepNumber = document.querySelector('#step-number');
const stepTotal = document.querySelector('#step-total');
const tabs = [...document.querySelectorAll('.tool-tab')];

const previewModal = document.querySelector('#preview-modal');
const previewBackdrop = document.querySelector('#preview-backdrop');
const previewClose = document.querySelector('#preview-close');
const previewModalTitle = document.querySelector('#preview-modal-title');
const previewModalSubtitle = document.querySelector('#preview-modal-subtitle');
const previewLoading = document.querySelector('#preview-loading');
const previewCanvas = document.querySelector('#preview-canvas');
const previewPrev = document.querySelector('#preview-prev');
const previewNext = document.querySelector('#preview-next');
const previewRotateLeft = document.querySelector('#preview-rotate-left');
const previewRotateRight = document.querySelector('#preview-rotate-right');

let mode = 'merge';
let files = [];
let pages = [];
let isProcessing = false;
let isAutoOrienting = false;
let pendingLoads = 0;

let mediaSessionId = 0;
const pdfPreviewStates = new Map();
const photoThumbCache = new Map();
const photoThumbInflight = new Map();
const thumbnailQueue = [];
let activeThumbnailRenders = 0;
let thumbnailObserver = null;

let activePreviewIndex = null;
let previewRenderToken = 0;
let lastFocusedElement = null;

const settings = {
  merge: {
    accept: '.pdf,application/pdf',
    title: 'Junte seus PDFs',
    description: 'Adicione dois ou mais PDFs, visualize as páginas, gire ou reordene antes de juntar.',
    dropTitle: 'Arraste seus PDFs até aqui',
    dropHint: 'ou <span class="browse-link">escolha os arquivos</span> no seu dispositivo',
    types: 'PDF',
    action: 'Juntar PDFs',
    tab: 'merge-tab',
    step: '01',
    total: '02',
  },
  photos: {
    accept: '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp',
    title: 'Transforme fotos em PDF',
    description: 'Escolha suas fotos, visualize, gire ou reordene antes de criar seu PDF.',
    dropTitle: 'Arraste suas fotos até aqui',
    dropHint: 'ou <span class="browse-link">escolha as imagens</span> no seu dispositivo',
    types: 'JPG · PNG · WEBP',
    action: 'Criar PDF',
    tab: 'photos-tab',
    step: '02',
    total: '03',
  },
  organize: {
    accept: '.pdf,application/pdf',
    title: 'Organize seu PDF',
    description: 'Visualize o conteúdo das páginas, gire para o lado certo, reordene ou remova.',
    dropTitle: 'Arraste seu PDF até aqui',
    dropHint: 'ou <span class="browse-link">escolha o arquivo</span> no seu dispositivo',
    types: 'PDF',
    action: 'Organizar PDF',
    tab: 'organize-tab',
    step: '03',
    total: '03',
  },
};

function isSupported(file, targetMode = mode) {
  if (targetMode === 'merge' || targetMode === 'organize') {
    return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  }

  return ['image/jpeg', 'image/png', 'image/webp'].includes(file.type)
    || /\.(jpe?g|png|webp)$/i.test(file.name);
}

function setStatus(message, kind = 'info', action = null) {
  statusMessage.replaceChildren();
  if (message) {
    const text = document.createElement('span');
    text.textContent = message;
    statusMessage.append(text);
  }
  if (action) {
    const button = document.createElement('button');
    button.className = 'status-action';
    button.type = 'button';
    button.textContent = action.label;
    button.addEventListener('click', action.onClick);
    statusMessage.append(button);
  }
  statusMessage.className = `status-message ${kind}`;
  statusMessage.hidden = !message;
}

function yieldToBrowser() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await worker(items[index], index);
    }
  }

  await Promise.all(Array.from(
    { length: Math.min(concurrency, items.length) },
    () => runWorker(),
  ));
  return results;
}

function destroyFilePreviewState(file) {
  photoThumbCache.delete(file);
  photoThumbInflight.delete(file);
  const state = pdfPreviewStates.get(file);
  if (!state) return;
  pdfPreviewStates.delete(file);
  state.thumbs.clear();
  state.inflight.clear();
  state.pdfjsDoc.destroy().catch(() => {});
}

function resetMediaSession() {
  mediaSessionId += 1;
  thumbnailQueue.length = 0;
  activeThumbnailRenders = 0;
  if (thumbnailObserver) {
    thumbnailObserver.disconnect();
    thumbnailObserver = null;
  }
  closePreviewModal();
  photoThumbCache.clear();
  photoThumbInflight.clear();
  for (const file of [...pdfPreviewStates.keys()]) {
    destroyFilePreviewState(file);
  }
}

function formatRotationLabel(rotation, compact = false) {
  if (rotation === 90) return compact ? '90° dir.' : 'Girada 90° à direita';
  if (rotation === 180) return compact ? '180°' : 'Girada 180°';
  if (rotation === 270) return compact ? '90° esq.' : 'Girada 90° à esquerda';
  return compact ? 'Original' : 'Orientação original';
}

function drawRotatedSource(targetCanvas, source, sourceWidth, sourceHeight, rotationDegrees, scale = 1) {
  const angle = ((rotationDegrees % 360) + 360) % 360;
  const swapSides = angle === 90 || angle === 270;
  const drawWidth = Math.max(1, Math.round(sourceWidth * scale));
  const drawHeight = Math.max(1, Math.round(sourceHeight * scale));

  targetCanvas.width = swapSides ? drawHeight : drawWidth;
  targetCanvas.height = swapSides ? drawWidth : drawHeight;

  const ctx = targetCanvas.getContext('2d');
  if (!ctx) return;
  ctx.save();
  ctx.translate(targetCanvas.width / 2, targetCanvas.height / 2);
  ctx.rotate((angle * Math.PI) / 180);
  ctx.drawImage(source, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
  ctx.restore();
}

function processThumbnailQueue() {
  while (activeThumbnailRenders < 2 && thumbnailQueue.length > 0) {
    const job = thumbnailQueue.shift();
    if (!job || job.sessionId !== mediaSessionId) continue;

    activeThumbnailRenders += 1;
    const renderPromise = job.kind === 'photo'
      ? renderBasePhotoThumbnail(job.file, job.sessionId)
      : renderBasePdfThumbnail(job.file, job.sourceIndex, job.sessionId);

    renderPromise
      .then((baseCanvas) => {
        if (job.sessionId === mediaSessionId) {
          job.onReady(baseCanvas);
        }
      })
      .finally(() => {
        activeThumbnailRenders -= 1;
        processThumbnailQueue();
      });
  }
}

function enqueueThumbnailRender(item, sessionId, onReady) {
  const cached = item.kind === 'photo'
    ? photoThumbCache.get(item.file)
    : pdfPreviewStates.get(item.file)?.thumbs.get(item.sourceIndex);

  if (cached) {
    onReady(cached);
    return;
  }

  thumbnailQueue.push({
    kind: item.kind,
    file: item.file,
    sourceIndex: item.sourceIndex,
    sessionId,
    onReady,
  });
  processThumbnailQueue();
}

async function renderBasePdfThumbnail(file, sourceIndex, sessionId) {
  const state = pdfPreviewStates.get(file);
  if (!state || sessionId !== mediaSessionId) return null;
  if (state.thumbs.has(sourceIndex)) return state.thumbs.get(sourceIndex);
  if (state.inflight.has(sourceIndex)) return state.inflight.get(sourceIndex);

  const task = (async () => {
    try {
      const pdfPage = await state.pdfjsDoc.getPage(sourceIndex + 1);
      if (sessionId !== mediaSessionId || !pdfPreviewStates.has(file)) return null;

      const baseViewport = pdfPage.getViewport({ scale: 1 });
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const maxDimension = Math.max(baseViewport.width, baseViewport.height) || 1;
      const scale = (260 * dpr) / maxDimension;
      const viewport = pdfPage.getViewport({ scale });

      const offscreen = document.createElement('canvas');
      offscreen.width = Math.max(1, Math.round(viewport.width));
      offscreen.height = Math.max(1, Math.round(viewport.height));
      await pdfPage.render({ canvas: offscreen, viewport }).promise;

      if (sessionId !== mediaSessionId || !pdfPreviewStates.has(file)) return null;
      state.thumbs.set(sourceIndex, offscreen);
      return offscreen;
    } catch {
      return null;
    } finally {
      state.inflight.delete(sourceIndex);
    }
  })();

  state.inflight.set(sourceIndex, task);
  return task;
}

async function renderBasePhotoThumbnail(file, sessionId) {
  if (sessionId !== mediaSessionId) return null;
  if (photoThumbCache.has(file)) return photoThumbCache.get(file);
  if (photoThumbInflight.has(file)) return photoThumbInflight.get(file);

  const task = (async () => {
    try {
      const image = await loadImage(file);
      if (sessionId !== mediaSessionId || !files.includes(file)) return null;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const maxDimension = Math.max(image.naturalWidth, image.naturalHeight) || 1;
      const scale = Math.min(1, (260 * dpr) / maxDimension);

      const offscreen = document.createElement('canvas');
      drawRotatedSource(offscreen, image, image.naturalWidth, image.naturalHeight, 0, scale);

      if (sessionId !== mediaSessionId || !files.includes(file)) return null;
      photoThumbCache.set(file, offscreen);
      return offscreen;
    } catch {
      return null;
    } finally {
      photoThumbInflight.delete(file);
    }
  })();

  photoThumbInflight.set(file, task);
  return task;
}

function updateModalHeaderAndControls() {
  if (activePreviewIndex === null || !pages[activePreviewIndex]) return;
  const page = pages[activePreviewIndex];
  const rotationText = formatRotationLabel(page.rotation, false);

  if (mode === 'photos') {
    previewModalTitle.textContent = `Foto ${activePreviewIndex + 1} de ${pages.length}`;
    previewModalSubtitle.textContent = `${page.file.name} · ${rotationText}`;
  } else {
    previewModalTitle.textContent = `Página ${activePreviewIndex + 1} de ${pages.length}`;
    previewModalSubtitle.textContent = mode === 'merge'
      ? `${page.file.name} (pág. ${page.sourceIndex + 1}) · ${rotationText}`
      : rotationText;
  }

  previewPrev.disabled = activePreviewIndex <= 0;
  previewNext.disabled = activePreviewIndex >= pages.length - 1;
}

async function renderModalPreview() {
  if (activePreviewIndex === null || !pages[activePreviewIndex]) return;
  const pageEntry = pages[activePreviewIndex];
  const token = ++previewRenderToken;

  updateModalHeaderAndControls();
  previewLoading.textContent = 'Carregando pré-visualização...';
  previewLoading.hidden = false;
  previewCanvas.hidden = true;

  try {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const maxWidth = Math.min(window.innerWidth - 96, 760);
    const maxHeight = Math.max(260, window.innerHeight - 250);

    if (mode === 'photos') {
      const image = await loadImage(pageEntry.file);
      if (token !== previewRenderToken) return;

      const swapSides = pageEntry.rotation === 90 || pageEntry.rotation === 270;
      const rotatedW = swapSides ? image.naturalHeight : image.naturalWidth;
      const rotatedH = swapSides ? image.naturalWidth : image.naturalHeight;
      const cssScale = Math.min(maxWidth / rotatedW, maxHeight / rotatedH, 1);

      drawRotatedSource(
        previewCanvas,
        image,
        image.naturalWidth,
        image.naturalHeight,
        pageEntry.rotation,
        Math.max(0.05, cssScale * dpr),
      );
      previewCanvas.style.maxWidth = `min(100%, ${Math.round(rotatedW * cssScale)}px)`;
    } else {
      const state = pdfPreviewStates.get(pageEntry.file);
      if (!state) return;

      const pdfPage = await state.pdfjsDoc.getPage(pageEntry.sourceIndex + 1);
      if (token !== previewRenderToken) return;

      const totalRotation = (pdfPage.rotate + pageEntry.rotation + 360) % 360;
      const baseViewport = pdfPage.getViewport({ scale: 1, rotation: totalRotation });
      const cssScale = Math.min(maxWidth / baseViewport.width, maxHeight / baseViewport.height, 2);
      const viewport = pdfPage.getViewport({ scale: Math.max(0.2, cssScale * dpr), rotation: totalRotation });

      previewCanvas.width = Math.max(1, Math.round(viewport.width));
      previewCanvas.height = Math.max(1, Math.round(viewport.height));
      previewCanvas.style.maxWidth = `min(100%, ${Math.round(viewport.width / dpr)}px)`;

      await pdfPage.render({ canvas: previewCanvas, viewport }).promise;
      if (token !== previewRenderToken) return;
    }

    previewLoading.hidden = true;
    previewCanvas.hidden = false;
  } catch {
    if (token !== previewRenderToken) return;
    previewLoading.textContent = 'Não foi possível carregar a pré-visualização.';
    previewLoading.hidden = false;
    previewCanvas.hidden = true;
  }
}

function openPreviewModal(index) {
  if (!pages[index]) return;
  if (mode !== 'photos' && !pdfPreviewStates.has(pages[index].file)) return;
  lastFocusedElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  activePreviewIndex = index;
  previewModal.hidden = false;
  renderModalPreview();
  previewClose.focus();
}

function closePreviewModal() {
  if (previewModal.hidden) return;
  previewRenderToken += 1;
  activePreviewIndex = null;
  previewModal.hidden = true;
  if (lastFocusedElement && lastFocusedElement.isConnected) {
    lastFocusedElement.focus();
  }
  lastFocusedElement = null;
}

async function loadPdfForPreview(file, sessionId) {
  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer.slice(0)) });
  const pdfjsDoc = await loadingTask.promise;

  if (sessionId !== mediaSessionId) {
    pdfjsDoc.destroy().catch(() => {});
    return null;
  }

  const pageIndices = Array.from({ length: pdfjsDoc.numPages }, (_, index) => index);
  pdfPreviewStates.set(file, {
    pdfjsDoc,
    thumbs: new Map(),
    inflight: new Map(),
    pageCount: pageIndices.length,
  });
  return pageIndices;
}

async function addFiles(selectedFiles, { fromFolder = false } = {}) {
  const orderedFiles = fromFolder
    ? [...selectedFiles].sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(
      b.webkitRelativePath || b.name,
      undefined,
      { numeric: true, sensitivity: 'base' },
    ))
    : selectedFiles;

  const accepted = [];
  const rejected = [];
  const photosToConvert = [];

  for (const file of orderedFiles) {
    if (!isSupported(file)) {
      rejected.push(file);
      if (mode === 'merge' && isSupported(file, 'photos')) photosToConvert.push(file);
      continue;
    }

    if (mode === 'organize' || !files.some((existing) => existing.name === file.name
      && existing.size === file.size
      && existing.lastModified === file.lastModified)) {
      accepted.push(file);
    }
  }

  if (mode === 'organize' && accepted.length) {
    resetMediaSession();
    const selectedFile = accepted[0];
    const sessionId = mediaSessionId;
    files = [selectedFile];
    pages = [];
    pendingLoads += 1;
    renderFiles();
    setStatus('Carregando pré-visualização das páginas...', 'info');

    try {
      const pageIndices = await loadPdfForPreview(selectedFile, sessionId);
      if (!pageIndices || sessionId !== mediaSessionId) return;

      pages = pageIndices.map((sourceIndex) => ({ file: selectedFile, sourceIndex, rotation: 0 }));
      setStatus('Visualize as páginas abaixo, gire para o lado certo e clique em Organizar PDF.', 'info');
    } catch (error) {
      if (sessionId !== mediaSessionId) return;
      resetMediaSession();
      files = [];
      pages = [];
      setStatus(`Não foi possível abrir o PDF. ${error instanceof Error ? error.message : ''}`, 'error');
    } finally {
      pendingLoads = Math.max(0, pendingLoads - 1);
      renderFiles();
    }
  } else if (mode === 'merge' && accepted.length) {
    const sessionId = mediaSessionId;
    pendingLoads += 1;
    renderFiles();
    setStatus('Carregando pré-visualização dos PDFs...', 'info');

    const failedNames = [];
    try {
      const loadedFiles = await mapWithConcurrency(accepted, 2, async (file, index) => {
        if (sessionId !== mediaSessionId) return;
        try {
          const pageIndices = await loadPdfForPreview(file, sessionId);
          if (!pageIndices || sessionId !== mediaSessionId) return null;
          setStatus(`Preparando pré-visualizações: ${index + 1} de ${accepted.length} arquivos...`, 'info');
          await yieldToBrowser();
          return { file, pageIndices };
        } catch {
          destroyFilePreviewState(file);
          failedNames.push(file.name);
          return null;
        }
      });

      if (sessionId !== mediaSessionId) return;
      for (const loaded of loadedFiles) {
        if (!loaded) continue;
        files.push(loaded.file);
        for (const sourceIndex of loaded.pageIndices) {
          pages.push({ file: loaded.file, sourceIndex, rotation: 0 });
        }
      }

      if (failedNames.length) {
        setStatus(`Não foi possível abrir: ${failedNames.join(', ')}. Verifique se estão protegidos por senha ou corrompidos.`, 'error');
      } else if (files.length >= 2) {
        setStatus('Visualize as páginas, gire ou reorganize como preferir e clique em Juntar PDFs.', 'info');
      } else {
        setStatus('Adicione mais pelo menos 1 PDF para juntar.', 'info');
      }
    } finally {
      pendingLoads = Math.max(0, pendingLoads - 1);
      renderFiles();
    }
  } else if (mode === 'photos' && accepted.length) {
    for (const file of accepted) {
      files.push(file);
      pages.push({ file, rotation: 0 });
    }
    renderFiles();
    setStatus('Visualize suas fotos abaixo, gire ou reordene antes de criar o PDF.', 'info');
  } else {
    renderFiles();
  }

  if (fromFolder) {
    if (!accepted.length) {
      const formats = mode === 'merge' ? 'arquivos PDF' : 'imagens JPG, PNG ou WEBP';
      setStatus(`Nenhum arquivo compatível encontrado nesta pasta. Selecione uma pasta com ${formats}.`, 'error');
    }
    return;
  }

  if (rejected.length) {
    if (photosToConvert.length) {
      const otherRejectedCount = rejected.length - photosToConvert.length;
      const otherFilesNote = otherRejectedCount
        ? ` ${otherRejectedCount} ${otherRejectedCount === 1 ? 'outro arquivo não foi aceito' : 'outros arquivos não foram aceitos'}.`
        : '';
      const photoMessage = photosToConvert.length === 1
        ? 'Esta foto não pode ser juntada como PDF.'
        : `Estas ${photosToConvert.length} fotos não podem ser juntadas como PDF.`;
      setStatus(
        `${photoMessage}${otherFilesNote}`,
        'error',
        {
          label: 'Converter fotos em PDF',
          onClick: () => {
            setMode('photos');
            addFiles(photosToConvert);
          },
        },
      );
    } else {
      const formats = mode === 'merge' || mode === 'organize' ? 'arquivos PDF' : 'imagens JPG, PNG ou WEBP';
      setStatus(`${rejected.length} ${rejected.length === 1 ? 'arquivo não aceito' : 'arquivos não aceitos'}. Selecione ${formats}.`, 'error');
    }
  }
}

function formatSize(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderMergeFileList() {
  const prevScrollTop = mergeFileList.scrollTop;
  mergeFileList.replaceChildren();

  const countsByFile = new Map();
  for (const page of pages) {
    countsByFile.set(page.file, (countsByFile.get(page.file) || 0) + 1);
  }

  files.forEach((file, index) => {
    const item = document.createElement('li');
    item.className = 'file-item';

    const icon = document.createElement('span');
    icon.className = 'file-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = 'PDF';

    const details = document.createElement('span');
    details.className = 'file-details';
    const name = document.createElement('span');
    name.className = 'file-name';
    name.textContent = file.name;
    const meta = document.createElement('span');
    meta.className = 'file-size';
    const count = countsByFile.get(file) || 0;
    meta.textContent = `${formatSize(file.size)} · ${count} ${count === 1 ? 'página' : 'páginas'}`;
    details.append(name, meta);

    const controls = document.createElement('span');
    controls.className = 'file-controls';
    controls.append(
      makeFileControl('↑', `Mover ${file.name} para cima`, () => moveFile(index, -1), index === 0, false, 'Mover arquivo acima'),
      makeFileControl('↓', `Mover ${file.name} para baixo`, () => moveFile(index, 1), index === files.length - 1, false, 'Mover arquivo abaixo'),
      makeFileControl('×', `Remover ${file.name}`, () => removeFile(index), false, true, 'Remover arquivo'),
    );

    item.append(icon, details, controls);
    mergeFileList.append(item);
  });

  mergeFileList.scrollTop = prevScrollTop;
}

function renderFiles() {
  const prevScrollTop = fileList.scrollTop;
  thumbnailQueue.length = 0;
  if (thumbnailObserver) {
    thumbnailObserver.disconnect();
    thumbnailObserver = null;
  }

  fileList.replaceChildren();
  fileArea.hidden = files.length === 0;
  dropzone.hidden = files.length > 0;
  folderPickRow.hidden = files.length > 0 || mode === 'organize';
  addFolderButton.hidden = mode === 'organize';
  mergeFilesSection.hidden = !(mode === 'merge' && files.length > 0);
  pagesSectionHeading.hidden = !(mode === 'merge' && pages.length > 0);
  autoOrientButton.hidden = pages.length === 0;
  autoOrientButton.disabled = isProcessing || isAutoOrienting || pendingLoads > 0 || pages.length === 0;
  workspace.classList.toggle('organize-active', pages.length > 0);
  fileList.classList.add('organize-grid');

  if (mode === 'organize') {
    addMoreLabel.textContent = 'Trocar PDF';
    fileCount.textContent = files.length
      ? `${files[0].name} · ${pages.length} ${pages.length === 1 ? 'página' : 'páginas'}`
      : '0 páginas';
  } else if (mode === 'photos') {
    addMoreLabel.textContent = 'Adicionar mais fotos';
    fileCount.textContent = `${pages.length} ${pages.length === 1 ? 'foto' : 'fotos'}`;
  } else {
    addMoreLabel.textContent = 'Adicionar mais arquivos';
    const fileLabel = `${files.length} ${files.length === 1 ? 'arquivo' : 'arquivos'}`;
    const pageLabel = `${pages.length} ${pages.length === 1 ? 'página' : 'páginas'}`;
    fileCount.textContent = pages.length ? `${fileLabel} · ${pageLabel}` : fileLabel;
    renderMergeFileList();
  }

  createButton.disabled = isProcessing
    || isAutoOrienting
    || pendingLoads > 0
    || pages.length === 0
    || (mode === 'merge' ? files.length < 2 : files.length < 1);

  const sessionId = mediaSessionId;
  const pendingThumbs = [];

  pages.forEach((page, index) => {
    const card = document.createElement('li');
    card.className = 'page-card';

    const itemKindLabel = mode === 'photos' ? `foto ${index + 1}` : `página ${index + 1}`;

    const thumbButton = document.createElement('button');
    thumbButton.type = 'button';
    thumbButton.className = 'page-thumb-button';
    thumbButton.setAttribute('aria-label', `Ampliar pré-visualização da ${itemKindLabel}`);
    thumbButton.title = 'Clique para ampliar';
    thumbButton.addEventListener('click', () => openPreviewModal(index));

    const badge = document.createElement('span');
    badge.className = 'page-number-badge';
    badge.textContent = String(index + 1).padStart(2, '0');

    const zoomPill = document.createElement('span');
    zoomPill.className = 'page-zoom-pill';
    zoomPill.setAttribute('aria-hidden', 'true');
    zoomPill.textContent = 'Ampliar';

    const canvas = document.createElement('canvas');
    canvas.className = 'page-thumb-canvas';

    const cached = mode === 'photos'
      ? photoThumbCache.get(page.file)
      : pdfPreviewStates.get(page.file)?.thumbs.get(page.sourceIndex);

    if (cached) {
      drawRotatedSource(canvas, cached, cached.width, cached.height, page.rotation);
      thumbButton.append(badge, canvas, zoomPill);
    } else {
      const loading = document.createElement('span');
      loading.className = 'page-thumb-loading';
      loading.textContent = 'Carregando...';
      canvas.hidden = true;
      thumbButton.append(badge, loading, canvas, zoomPill);
      pendingThumbs.push({
        element: thumbButton,
        kind: mode === 'photos' ? 'photo' : 'pdf',
        file: page.file,
        sourceIndex: page.sourceIndex,
        getRotation: () => page.rotation,
        canvas,
        loading,
      });
    }

    const meta = document.createElement('div');
    meta.className = 'page-card-meta';
    const title = document.createElement('span');
    title.className = 'page-card-title';
    title.textContent = mode === 'photos' ? `Foto ${index + 1}` : `Página ${index + 1}`;
    const rotationText = document.createElement('span');
    rotationText.className = `page-card-rotation${page.rotation ? ' is-rotated' : ''}`;
    rotationText.textContent = formatRotationLabel(page.rotation, true);
    meta.append(title, rotationText);

    card.append(thumbButton, meta);

    if (mode === 'merge' || mode === 'photos') {
      const source = document.createElement('div');
      source.className = 'page-card-source';
      const label = mode === 'photos'
        ? `${page.file.name} · ${formatSize(page.file.size)}`
        : `${page.file.name} · pág. ${page.sourceIndex + 1}`;
      source.textContent = label;
      source.title = label;
      card.append(source);
    }

    const controls = document.createElement('div');
    controls.className = 'page-card-controls';
    controls.append(
      makeFileControl('↶', `Girar ${itemKindLabel} para a esquerda`, () => rotatePage(index, -90), false, false, 'Girar 90° à esquerda'),
      makeFileControl('↷', `Girar ${itemKindLabel} para a direita`, () => rotatePage(index, 90), false, false, 'Girar 90° à direita'),
      makeFileControl('←', `Mover ${itemKindLabel} para trás`, () => movePage(index, -1), index === 0, false, 'Mover antes'),
      makeFileControl('→', `Mover ${itemKindLabel} para frente`, () => movePage(index, 1), index === pages.length - 1, false, 'Mover depois'),
      makeFileControl('×', `Remover ${itemKindLabel}`, () => removePage(index), false, true, mode === 'photos' ? 'Remover foto' : 'Remover página'),
    );

    card.append(controls);
    fileList.append(card);
  });

  if (pendingThumbs.length) {
    const renderItem = (item) => {
      enqueueThumbnailRender(item, sessionId, (baseCanvas) => {
        if (sessionId !== mediaSessionId || !item.canvas.isConnected) return;
        if (!baseCanvas) {
          item.loading.textContent = 'Sem pré-visualização';
          return;
        }
        drawRotatedSource(item.canvas, baseCanvas, baseCanvas.width, baseCanvas.height, item.getRotation());
        item.canvas.hidden = false;
        item.loading.remove();
      });
    };

    if ('IntersectionObserver' in window) {
      const pendingByEl = new Map(pendingThumbs.map((item) => [item.element, item]));
      thumbnailObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const item = pendingByEl.get(entry.target);
          if (!item) continue;
          thumbnailObserver?.unobserve(entry.target);
          pendingByEl.delete(entry.target);
          renderItem(item);
        }
      }, { root: fileList, rootMargin: '180px' });

      pendingThumbs.forEach((item) => thumbnailObserver.observe(item.element));
    } else {
      pendingThumbs.forEach(renderItem);
    }
  }

  fileList.scrollTop = prevScrollTop;
}

function makeFileControl(label, description, onClick, disabled, remove = false, titleText = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `file-control${remove ? ' remove-file' : ''}`;
  button.textContent = label;
  button.setAttribute('aria-label', description);
  if (titleText) button.title = titleText;
  button.disabled = disabled;
  button.addEventListener('click', onClick);
  return button;
}

function moveFile(index, direction) {
  const target = index + direction;
  if (target < 0 || target >= files.length) return;
  [files[index], files[target]] = [files[target], files[index]];

  if (mode === 'merge') {
    const activePage = activePreviewIndex !== null ? pages[activePreviewIndex] : null;
    const pagesByFile = new Map(files.map((file) => [file, []]));
    for (const page of pages) {
      pagesByFile.get(page.file)?.push(page);
    }
    pages = files.flatMap((file) => pagesByFile.get(file) || []);
    if (activePage) {
      activePreviewIndex = pages.indexOf(activePage);
      updateModalHeaderAndControls();
    }
    setStatus('A ordem dos arquivos foi atualizada.', 'info');
  }

  renderFiles();
}

function rotatePage(index, degreesDelta) {
  if (!pages[index]) return;
  pages[index].rotation = (pages[index].rotation + degreesDelta + 360) % 360;
  renderFiles();
  if (activePreviewIndex === index) {
    renderModalPreview();
  }
  setStatus('As alterações serão aplicadas ao baixar o novo PDF.', 'info');
}

function movePage(index, direction) {
  const target = index + direction;
  if (target < 0 || target >= pages.length) return;
  [pages[index], pages[target]] = [pages[target], pages[index]];
  if (mode === 'photos') {
    files = pages.map((page) => page.file);
  }
  if (activePreviewIndex === index) activePreviewIndex = target;
  else if (activePreviewIndex === target) activePreviewIndex = index;
  renderFiles();
  if (activePreviewIndex !== null) updateModalHeaderAndControls();
  setStatus(mode === 'photos' ? 'A ordem das fotos foi alterada.' : 'A ordem das páginas foi alterada.', 'info');
}

function removePage(index) {
  const [removed] = pages.splice(index, 1);
  if (removed && !pages.some((page) => page.file === removed.file)) {
    files = files.filter((file) => file !== removed.file);
    destroyFilePreviewState(removed.file);
  }

  if (activePreviewIndex !== null) {
    if (pages.length === 0) {
      closePreviewModal();
    } else if (activePreviewIndex === index) {
      activePreviewIndex = Math.min(index, pages.length - 1);
      renderModalPreview();
    } else if (activePreviewIndex > index) {
      activePreviewIndex -= 1;
      updateModalHeaderAndControls();
    }
  }
  renderFiles();
  setStatus(
    mode === 'photos'
      ? 'Foto removida da lista.'
      : 'Página removida. O arquivo original não foi alterado.',
    'info',
  );
}

function removeFile(index) {
  const [removed] = files.splice(index, 1);
  if (removed && mode === 'merge') {
    const activePage = activePreviewIndex !== null ? pages[activePreviewIndex] : null;
    pages = pages.filter((page) => page.file !== removed);
    destroyFilePreviewState(removed);

    if (activePreviewIndex !== null) {
      if (pages.length === 0) {
        closePreviewModal();
      } else if (!activePage || activePage.file === removed) {
        activePreviewIndex = Math.min(activePreviewIndex, pages.length - 1);
        renderModalPreview();
      } else {
        activePreviewIndex = pages.indexOf(activePage);
        updateModalHeaderAndControls();
      }
    }
  }
  renderFiles();
  if (mode === 'merge' && files.length === 1) {
    setStatus('Adicione mais pelo menos 1 PDF para juntar.', 'info');
  } else {
    setStatus('');
  }
}

function setMode(nextMode) {
  if (mode === nextMode || isProcessing || isAutoOrienting) return;
  resetMediaSession();
  pendingLoads = 0;
  mode = nextMode;
  files = [];
  pages = [];
  const config = settings[mode];

  tabs.forEach((tab) => {
    const active = tab.dataset.mode === mode;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  panel.setAttribute('aria-labelledby', config.tab);
  toolTitle.textContent = config.title;
  toolDescription.textContent = config.description;
  dropTitle.textContent = config.dropTitle;
  dropHint.innerHTML = config.dropHint;
  fileTypes.textContent = config.types;
  actionLabel.textContent = config.action;
  stepNumber.textContent = config.step;
  stepTotal.textContent = config.total;
  fileInput.accept = config.accept;
  setStatus('');
  renderFiles();
}

function downloadPdf(bytes, filename) {
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function getOutputName(name) {
  const cleaned = name.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/\.+$/g, '');
  return `${cleaned || 'documento'}.pdf`;
}

async function buildPdfFromPages(pageEntries, outputFilename) {
  const outputPdf = await PDFDocument.create();
  const loadedSources = new Map();

  for (let index = 0; index < pageEntries.length; index += 1) {
    const pageEntry = pageEntries[index];
    let sourcePdf = loadedSources.get(pageEntry.file);
    if (!sourcePdf) {
      sourcePdf = await PDFDocument.load(await pageEntry.file.arrayBuffer());
      loadedSources.set(pageEntry.file, sourcePdf);
    }

    const [page] = await outputPdf.copyPages(sourcePdf, [pageEntry.sourceIndex]);
    if (pageEntry.rotation) {
      const currentRotation = page.getRotation().angle;
      page.setRotation(degrees((currentRotation + pageEntry.rotation + 360) % 360));
    }
    outputPdf.addPage(page);

    if (index > 0 && index % 25 === 0) {
      setStatus(`Montando o PDF: ${index + 1} de ${pageEntries.length} páginas...`, 'info');
      await yieldToBrowser();
    }
  }

  setStatus('Compactando e preparando o download...', 'info');
  await yieldToBrowser();
  downloadPdf(await outputPdf.save(), outputFilename);
}

async function mergePdfs() {
  if (files.length < 2 || !pages.length) return;
  await buildPdfFromPages(pages, 'pdfs-juntos.pdf');
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();

    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Não foi possível abrir a imagem "${file.name}".`));
    };
    image.src = url;
  });
}

function getJpegExifOrientation(buffer) {
  const view = new DataView(buffer);
  if (view.byteLength < 4 || view.getUint16(0, false) !== 0xffd8) return 1;

  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    const marker = view.getUint16(offset, false);
    offset += 2;

    if (marker === 0xffe1) {
      if (offset + 8 > view.byteLength) return 1;
      const length = view.getUint16(offset, false);
      if (view.getUint32(offset + 2, false) !== 0x45786966) {
        offset += length;
        continue;
      }
      const tiffStart = offset + 8;
      if (tiffStart + 8 > view.byteLength) return 1;
      const littleEndian = view.getUint16(tiffStart, false) === 0x4949;
      const firstIfdOffset = view.getUint32(tiffStart + 4, littleEndian);
      const ifdStart = tiffStart + firstIfdOffset;
      if (ifdStart + 2 > view.byteLength) return 1;
      const entries = view.getUint16(ifdStart, littleEndian);
      for (let i = 0; i < entries; i += 1) {
        const entryOffset = ifdStart + 2 + i * 12;
        if (entryOffset + 12 > view.byteLength) break;
        if (view.getUint16(entryOffset, littleEndian) === 0x0112) {
          return view.getUint16(entryOffset + 8, littleEndian);
        }
      }
      return 1;
    }

    if ((marker & 0xff00) !== 0xff00) break;
    if (marker === 0xffda || marker === 0xffd9) break;
    if (offset + 2 > view.byteLength) break;
    offset += view.getUint16(offset, false);
  }
  return 1;
}

async function embedImage(pdf, file, rotation = 0) {
  const bytes = await file.arrayBuffer();
  const type = file.type || (file.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg');
  const isPng = type === 'image/png' || /\.png$/i.test(file.name);
  const isJpeg = type === 'image/jpeg' || /\.(jpe?g)$/i.test(file.name);

  if (rotation === 0) {
    try {
      if (isPng) {
        return await pdf.embedPng(bytes);
      }
      if (isJpeg && getJpegExifOrientation(bytes) === 1) {
        return await pdf.embedJpg(bytes);
      }
    } catch {
      // Re-encode malformed or browser-incompatible image files using the browser decoder.
    }
  }

  const image = await loadImage(file);
  const canvas = document.createElement('canvas');
  drawRotatedSource(canvas, image, image.naturalWidth, image.naturalHeight, rotation);

  const outputMime = isJpeg ? 'image/jpeg' : 'image/png';
  const encodedBlob = await new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error(`Não foi possível converter a imagem "${file.name}".`));
    }, outputMime, isJpeg ? 0.92 : undefined);
  });

  const encodedBytes = await encodedBlob.arrayBuffer();
  return isJpeg ? pdf.embedJpg(encodedBytes) : pdf.embedPng(encodedBytes);
}

async function createPhotoPdf() {
  const pdf = await PDFDocument.create();
  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const margin = 28;
  const embeddedImages = new Map();

  for (let index = 0; index < pages.length; index += 1) {
    const pageEntry = pages[index];
    const cacheKey = `${pageEntry.rotation}:${pageEntry.file.name}:${pageEntry.file.size}:${pageEntry.file.lastModified}`;
    let image = embeddedImages.get(cacheKey);
    if (!image) {
      image = await embedImage(pdf, pageEntry.file, pageEntry.rotation);
      embeddedImages.set(cacheKey, image);
    }
    const isLandscape = image.width > image.height;
    const width = isLandscape ? pageHeight : pageWidth;
    const height = isLandscape ? pageWidth : pageHeight;
    const scale = Math.min((width - margin * 2) / image.width, (height - margin * 2) / image.height);
    const drawWidth = image.width * scale;
    const drawHeight = image.height * scale;
    const page = pdf.addPage([width, height]);
    page.drawImage(image, {
      x: (width - drawWidth) / 2,
      y: (height - drawHeight) / 2,
      width: drawWidth,
      height: drawHeight,
    });

    if (index > 0 && index % 5 === 0) {
      setStatus(`Montando o PDF: ${index + 1} de ${pages.length} fotos...`, 'info');
      await yieldToBrowser();
    }
  }

  setStatus('Compactando e preparando o download...', 'info');
  await yieldToBrowser();
  downloadPdf(await pdf.save(), 'fotos-em-pdf.pdf');
}

async function organizePdf() {
  if (!files.length || !pages.length) return;
  const baseName = getOutputName(files[0].name).replace(/\.pdf$/i, '');
  await buildPdfFromPages(pages, `${baseName}-organizado.pdf`);
}

async function detectPageCorrection(pageEntry) {
  if (mode === 'photos') {
    const image = await loadImage(pageEntry.file);
    return image.naturalWidth > image.naturalHeight ? 90 : 0;
  }

  const state = pdfPreviewStates.get(pageEntry.file);
  if (!state) return 0;

  const pdfPage = await state.pdfjsDoc.getPage(pageEntry.sourceIndex + 1);
  const viewport = pdfPage.getViewport({ scale: 1 });
  const textContent = await pdfPage.getTextContent();

  const weights = { 0: 0, 90: 0, 180: 0, 270: 0 };
  let totalWeight = 0;

  for (const item of textContent.items) {
    const text = typeof item.str === 'string' ? item.str.trim() : '';
    if (!text || !Array.isArray(item.transform) || item.transform.length < 6) continue;

    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const angleDeg = (Math.atan2(tx[1], tx[0]) * 180) / Math.PI;
    const quadrant = ((Math.round(angleDeg / 90) * 90) % 360 + 360) % 360;
    weights[quadrant] += text.length;
    totalWeight += text.length;
  }

  if (totalWeight >= 3) {
    let dominantQuadrant = 0;
    let dominantWeight = -1;
    for (const angle of [0, 90, 180, 270]) {
      if (weights[angle] > dominantWeight) {
        dominantWeight = weights[angle];
        dominantQuadrant = angle;
      }
    }
    if (dominantWeight / totalWeight >= 0.6) {
      return (360 - dominantQuadrant) % 360;
    }
  }

  return viewport.width > viewport.height ? 90 : 0;
}

async function autoOrientPages() {
  if (isProcessing || isAutoOrienting || pendingLoads > 0 || !pages.length) return;

  const sessionId = mediaSessionId;
  isAutoOrienting = true;
  autoOrientButton.disabled = true;
  autoOrientLabel.textContent = 'Organizando...';
  createButton.disabled = true;
  setStatus('Verificando páginas na horizontal...', 'info');

  let changedCount = 0;

  try {
    for (let i = 0; i < pages.length; i += 1) {
      if (sessionId !== mediaSessionId) return;
      const pageEntry = pages[i];
      const correction = await detectPageCorrection(pageEntry);
      if (sessionId !== mediaSessionId) return;

      if (pageEntry.rotation !== correction) {
        pageEntry.rotation = correction;
        changedCount += 1;
      }

      if (i > 0 && i % 10 === 0) {
        setStatus(`Verificando orientação: ${i + 1} de ${pages.length} páginas...`, 'info');
        await yieldToBrowser();
      }
    }

    renderFiles();
    if (activePreviewIndex !== null) {
      renderModalPreview();
    }

    if (changedCount > 0) {
      setStatus(
        `${changedCount} ${changedCount === 1 ? 'página girada para a vertical' : 'páginas giradas para a vertical'}.`,
        'success',
      );
    } else {
      setStatus('Todas as páginas já estão na vertical.', 'info');
    }
  } catch (error) {
    console.error('Erro ao organizar automaticamente:', error);
    if (sessionId === mediaSessionId) {
      setStatus('Não foi possível organizar automaticamente.', 'error');
    }
  } finally {
    isAutoOrienting = false;
    autoOrientLabel.textContent = 'Organizar automaticamente';
    renderFiles();
  }
}

async function createDocument() {
  if (isProcessing || isAutoOrienting || pendingLoads > 0 || files.length === 0 || pages.length === 0
    || (mode === 'merge' && files.length < 2)) return;
  isProcessing = true;
  createButton.disabled = true;
  actionLabel.textContent = 'Preparando seu PDF...';
  setStatus('Estamos preparando seu arquivo. Isso pode levar alguns instantes.', 'info');

  try {
    if (mode === 'merge') await mergePdfs();
    else if (mode === 'organize') await organizePdf();
    else await createPhotoPdf();
    setStatus('Pronto! Seu PDF foi baixado com sucesso.', 'success');
  } catch (error) {
    setStatus(`Não foi possível criar o PDF. ${error instanceof Error ? error.message : 'Verifique os arquivos e tente novamente.'}`, 'error');
  } finally {
    isProcessing = false;
    actionLabel.textContent = settings[mode].action;
    renderFiles();
  }
}

tabs.forEach((tab) => tab.addEventListener('click', () => setMode(tab.dataset.mode)));
dropzone.addEventListener('click', () => fileInput.click());
pickFolderButton.addEventListener('click', () => folderInput.click());
addMoreButton.addEventListener('click', () => fileInput.click());
addFolderButton.addEventListener('click', () => folderInput.click());
fileInput.addEventListener('change', (event) => {
  addFiles(event.target.files);
  fileInput.value = '';
});
folderInput.addEventListener('change', (event) => {
  addFiles(event.target.files, { fromFolder: true });
  folderInput.value = '';
});
clearFilesButton.addEventListener('click', () => {
  resetMediaSession();
  isAutoOrienting = false;
  autoOrientLabel.textContent = 'Organizar automaticamente';
  pendingLoads = 0;
  files = [];
  pages = [];
  renderFiles();
  setStatus('');
});
autoOrientButton.addEventListener('click', autoOrientPages);
createButton.addEventListener('click', createDocument);

previewBackdrop.addEventListener('click', closePreviewModal);
previewClose.addEventListener('click', closePreviewModal);
previewPrev.addEventListener('click', () => {
  if (activePreviewIndex !== null && activePreviewIndex > 0) {
    activePreviewIndex -= 1;
    renderModalPreview();
  }
});
previewNext.addEventListener('click', () => {
  if (activePreviewIndex !== null && activePreviewIndex < pages.length - 1) {
    activePreviewIndex += 1;
    renderModalPreview();
  }
});
previewRotateLeft.addEventListener('click', () => {
  if (activePreviewIndex !== null) rotatePage(activePreviewIndex, -90);
});
previewRotateRight.addEventListener('click', () => {
  if (activePreviewIndex !== null) rotatePage(activePreviewIndex, 90);
});

document.addEventListener('keydown', (event) => {
  if (previewModal.hidden) return;
  if (event.key === 'Escape') {
    closePreviewModal();
  } else if (event.key === 'ArrowLeft' && activePreviewIndex > 0) {
    activePreviewIndex -= 1;
    renderModalPreview();
  } else if (event.key === 'ArrowRight' && activePreviewIndex < pages.length - 1) {
    activePreviewIndex += 1;
    renderModalPreview();
  }
});

for (const eventName of ['dragenter', 'dragover']) {
  dropzone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropzone.classList.add('dragging');
  });
}
for (const eventName of ['dragleave', 'drop']) {
  dropzone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropzone.classList.remove('dragging');
  });
}
dropzone.addEventListener('drop', (event) => addFiles(event.dataTransfer.files));
