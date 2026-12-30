// Planet builder: draw a custom planet, save it, and play it from the level
// select popup. Custom planets are stored together under one localStorage key.

const CUSTOM_PLANETS_KEY = 'annihilate_earth_custom_planets';
// Browsers give a site about 5 MB. Leave plenty of room for the main save.
const CUSTOM_PLANETS_MAX_CHARS = 3000000;
const BUILDER_DEFAULT_SIZE = 240;
const BUILDER_DEFAULT_ROTATION = 25; // slider units, 25 = 1.0x
const FLOOD_FILL_TOLERANCE = 18;

let customPlanets = [];
let activeCustomPlanet = null; // the saved planet being played

const builder = {
    host: null,          // helpers handed over by main.js
    tool: 'brush',
    brushSize: 8,
    color: '#00d9ff',
    lastPos: null,       // last canvas position of the stroke in progress
    previewSize: null,   // planet size while its slider is being dragged
    coreFlashUntil: 0,
    circleFlashUntil: 0,
    draft: null,         // drawing kept when the builder is closed
    draftName: '',       // name the current drawing was last saved under
    enforceCircle: true,
    returnPlanet: 'earth',
    planetToDelete: null
};

// ---------- Storage ----------

function loadCustomPlanets() {
    try {
        const parsed = JSON.parse(window.safeLocalStorage.getItem(CUSTOM_PLANETS_KEY) || '[]');
        customPlanets = Array.isArray(parsed) ? parsed.filter(p => p && p.name && p.image) : [];
    } catch (e) {
        console.error('Could not read custom planets', e);
        customPlanets = [];
    }
}

// Returns false, changing nothing, if the list doesn't fit in storage.
function storeCustomPlanets(list) {
    const json = JSON.stringify(list);
    if (json.length > CUSTOM_PLANETS_MAX_CHARS) return false;
    const previous = window.safeLocalStorage.getItem(CUSTOM_PLANETS_KEY);
    window.safeLocalStorage.setItem(CUSTOM_PLANETS_KEY, json);
    // safeLocalStorage hides quota errors, so read it back to be sure
    if (window.safeLocalStorage.getItem(CUSTOM_PLANETS_KEY) !== json) {
        if (previous !== null) window.safeLocalStorage.setItem(CUSTOM_PLANETS_KEY, previous);
        return false;
    }
    customPlanets = list;
    return true;
}

function findCustomPlanet(name) {
    return customPlanets.find(p => p.name.toUpperCase() === name.toUpperCase());
}

// "MOON" -> "MOON 2" when MOON is taken
function getFreePlanetName(base) {
    let name = base;
    for (let n = 2; findCustomPlanet(name); n++) name = `${base} ${n}`;
    return name;
}

function getDefaultPlanetName() {
    let n = 1;
    while (findCustomPlanet(`PLANET ${n}`)) n++;
    return `PLANET ${n}`;
}

function getCustomPlanetName() {
    return activeCustomPlanet ? activeCustomPlanet.name.toUpperCase() : '';
}

// Photos are much smaller as WebP; simple drawings stay lossless PNG.
function exportPlanetImage() {
    const png = hiddenCanvas.toDataURL('image/png');
    if (png.length < 80000) return png;
    const webp = hiddenCanvas.toDataURL('image/webp', 0.92);
    return webp.length < png.length ? webp : png;
}

// ---------- Drawing ----------

function builderScreenToLocal(screenX, screenY) {
    const dx = (screenX - CENTER_X) / planetScale;
    const dy = (screenY - CENTER_Y) / planetScale;
    const cos = Math.cos(-planetRotation);
    const sin = Math.sin(-planetRotation);
    return {
        x: dx * cos - dy * sin + planetCenterX,
        y: dx * sin + dy * cos + planetCenterY
    };
}

function clipToPlanetCircle() {
    hiddenCtx.beginPath();
    hiddenCtx.arc(hiddenCanvas.width / 2, hiddenCanvas.height / 2, getPlanetSize() / 2, 0, Math.PI * 2);
    hiddenCtx.clip();
}

function drawBuilderStroke(from, to) {
    hiddenCtx.save();
    if (builder.enforceCircle) clipToPlanetCircle();
    if (builder.tool === 'eraser') hiddenCtx.globalCompositeOperation = 'destination-out';
    hiddenCtx.strokeStyle = builder.color;
    hiddenCtx.lineWidth = builder.brushSize * 2;
    hiddenCtx.lineCap = 'round';
    hiddenCtx.lineJoin = 'round';
    hiddenCtx.beginPath();
    hiddenCtx.moveTo(from.x, from.y);
    hiddenCtx.lineTo(to.x + 0.01, to.y); // a zero-length line draws nothing
    hiddenCtx.stroke();
    hiddenCtx.restore();
}

function floodFill(startX, startY, colorHex) {
    const rgb = parseInt(colorHex.slice(1), 16);
    const r = rgb >> 16, g = (rgb >> 8) & 255, b = rgb & 255;
    const w = hiddenCanvas.width, h = hiddenCanvas.height;
    const x0 = Math.floor(startX), y0 = Math.floor(startY);
    if (x0 < 0 || x0 >= w || y0 < 0 || y0 >= h) return;

    const imgData = hiddenCtx.getImageData(0, 0, w, h);
    const data = imgData.data;
    const start = y0 * w + x0;
    const sr = data[start * 4], sg = data[start * 4 + 1], sb = data[start * 4 + 2];
    if (data[start * 4 + 3] === 0) return; // empty space

    // Visited pixels are tracked separately: a fill color close to the old one
    // would otherwise keep matching and never finish.
    const visited = new Uint8Array(w * h);
    const stack = [start];
    visited[start] = 1;
    const visit = (p) => {
        if (visited[p]) return;
        visited[p] = 1;
        const i = p * 4;
        if (data[i + 3] === 0) return;
        const dr = data[i] - sr, dg = data[i + 1] - sg, db = data[i + 2] - sb;
        if (dr * dr + dg * dg + db * db <= FLOOD_FILL_TOLERANCE * FLOOD_FILL_TOLERANCE) stack.push(p);
    };
    while (stack.length > 0) {
        const p = stack.pop();
        const i = p * 4;
        data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
        const x = p % w;
        if (x > 0) visit(p - 1);
        if (x < w - 1) visit(p + 1);
        if (p >= w) visit(p - w);
        if (p < w * (h - 1)) visit(p + w);
    }
    hiddenCtx.putImageData(imgData, 0, 0);
}

// Recount after the drawing changed. The planet stays centered on the canvas
// while editing, and an empty canvas still counts as "there" so new strokes show.
function commitBuilderDrawing() {
    sharedPlanetData = null; // strokes don't invalidate the cached pixels by themselves
    calculateCenterOfMass();
    planetCenterX = hiddenCanvas.width / 2;
    planetCenterY = hiddenCanvas.height / 2;
    currentPixelCount = Math.max(1, currentPixelCount);
    initialPixelCount = currentPixelCount;
    initialCorePixelCount = currentCorePixelCount;
}

function handlePlanetBuilderInput(type, x, y) {
    if (type === 'down') {
        const pos = builderScreenToLocal(x, y);
        if (builder.tool === 'bucket') {
            floodFill(pos.x, pos.y, builder.color);
            commitBuilderDrawing();
        } else {
            builder.lastPos = pos;
            drawBuilderStroke(pos, pos);
        }
    } else if (type === 'move') {
        if (!builder.lastPos) return;
        const pos = builderScreenToLocal(x, y);
        drawBuilderStroke(builder.lastPos, pos);
        builder.lastPos = pos;
    } else if (type === 'up' && builder.lastPos) {
        builder.lastPos = null;
        commitBuilderDrawing();
    }
}

// Called every frame: the planet turns under a brush that is held still.
function updatePlanetBuilder() {
    if (builder.lastPos) handlePlanetBuilderInput('move', pointerX, pointerY);
}

// Outlines drawn over the planet while the builder is open
function drawPlanetBuilderGuides(ctx) {
    const now = Date.now();
    const circle = (radius, color, alpha) => {
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
        ctx.strokeStyle = color;
        ctx.lineWidth = 3;
        ctx.setLineDash([10, 7]);
        ctx.beginPath();
        ctx.arc(CENTER_X, CENTER_Y, radius * planetScale, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
    };
    if (builder.previewSize) circle(builder.previewSize / 2, '#00ffaa', 0.9);
    if (now < builder.circleFlashUntil) {
        circle(getPlanetSize() / 2, '#00d9ff', (builder.circleFlashUntil - now) / 750);
    }
    if (now < builder.coreFlashUntil && customPlanetHasCore) {
        circle(getCoreRadius(getPlanetSize()), '#ff8c00', (builder.coreFlashUntil - now) / 750);
    }
}

// Scales the drawing along with the planet so resizing doesn't erase it.
function resizeBuilderPlanet(newSize) {
    if (newSize === customPlanetSize) return;
    const w = hiddenCanvas.width, h = hiddenCanvas.height;
    const copy = copyHiddenCanvas();
    const ratio = newSize / customPlanetSize;
    customPlanetSize = newSize;
    hiddenCtx.clearRect(0, 0, w, h);
    hiddenCtx.drawImage(copy, w / 2 * (1 - ratio), h / 2 * (1 - ratio), w * ratio, h * ratio);
    initializePlanet();
    commitBuilderDrawing();
}

function copyHiddenCanvas() {
    const copy = document.createElement('canvas');
    copy.width = hiddenCanvas.width;
    copy.height = hiddenCanvas.height;
    copy.getContext('2d').drawImage(hiddenCanvas, 0, 0);
    return copy;
}

function importPlanetImage(file) {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
        URL.revokeObjectURL(url);
        if (gameMode !== 'builder') return;
        const size = getPlanetSize();
        const w = hiddenCanvas.width, h = hiddenCanvas.height;
        // Crop to a centered square so the picture isn't stretched
        const side = Math.min(img.naturalWidth, img.naturalHeight);
        hiddenCtx.clearRect(0, 0, w, h);
        hiddenCtx.save();
        if (builder.enforceCircle) clipToPlanetCircle();
        hiddenCtx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side,
            (w - size) / 2, (h - size) / 2, size, size);
        hiddenCtx.restore();
        commitBuilderDrawing();
        soundManager.play('sfx_ui_switch');
    };
    img.onerror = () => {
        URL.revokeObjectURL(url);
        showUnlockNotification(builder.host.getTranslation('uploadFailed'));
    };
    img.src = url;
}

// ---------- Opening, closing and playing ----------

function syncBuilderControls() {
    const rotation = Math.round(customPlanetRotationSpeed * 25);
    document.getElementById('builder-size').value = customPlanetSize;
    document.getElementById('builder-size-value').textContent = customPlanetSize + 'km';
    document.getElementById('builder-rotation').value = rotation;
    document.getElementById('builder-rotation-value').textContent = customPlanetRotationSpeed.toFixed(1) + 'x';
    paintSlider(document.getElementById('builder-size'));
    paintSlider(document.getElementById('builder-rotation'));
    document.getElementById('builder-core').checked = customPlanetHasCore;
    document.getElementById('builder-circle').checked = builder.enforceCircle;
}

function openPlanetBuilder() {
    if (gameMode === 'builder' || isPlanetSwitching) return;
    if (window.PlatformBridge) window.PlatformBridge.gameplayStop();

    builder.returnPlanet = currentPlanet;
    gameMode = 'builder';
    currentPlanet = 'custom';
    document.body.classList.add('builder-mode');

    const draft = builder.draft;
    customPlanetSize = draft ? draft.size : BUILDER_DEFAULT_SIZE;
    customPlanetHasCore = draft ? draft.hasCore : true;
    customPlanetRotationSpeed = draft ? draft.rotationSpeed : BUILDER_DEFAULT_ROTATION / 25;
    hiddenCtx.clearRect(0, 0, hiddenCanvas.width, hiddenCanvas.height);
    if (draft) hiddenCtx.drawImage(draft.canvas, 0, 0);

    syncBuilderControls();
    resetGame(true);
    commitBuilderDrawing();
}

function closePlanetBuilder() {
    if (gameMode !== 'builder') return;
    handlePlanetBuilderInput('up');
    builder.previewSize = null;
    builder.draft = {
        canvas: copyHiddenCanvas(),
        size: customPlanetSize,
        hasCore: customPlanetHasCore,
        rotationSpeed: customPlanetRotationSpeed
    };
    gameMode = 'gameplay';
    document.body.classList.remove('builder-mode');

    if (builder.returnPlanet === 'custom' && activeCustomPlanet) {
        playCustomPlanet(activeCustomPlanet);
        return;
    }
    currentPlanet = builder.returnPlanet;
    builder.host.updateGameTitle();
    resetGame(false);
    builder.host.showGameplayUi();
}

// isPlanetSwitch: true when leaving another planet mid-game, as for the
// built-in planets (the platform then already counts gameplay as running).
function playCustomPlanet(planet, isPlanetSwitch = false) {
    if (isPlanetSwitching) return;
    isPlanetSwitching = true;
    const img = new Image();
    img.onload = () => setTimeout(() => {
        activeCustomPlanet = planet;
        currentPlanet = 'custom';
        customPlanetSize = planet.size;
        customPlanetHasCore = planet.hasCore;
        customPlanetRotationSpeed = planet.rotationSpeed;
        document.querySelectorAll('.planet-btn').forEach(b => b.classList.remove('selected'));

        hiddenCtx.clearRect(0, 0, hiddenCanvas.width, hiddenCanvas.height);
        hiddenCtx.drawImage(img, 0, 0);
        builder.host.updateGameTitle();
        planetTimeSpent = 0;
        gameplayStarted = true;
        resetGame(true, isPlanetSwitch);

        isPlanetSwitching = false;
        zoomProgress = 0;
        planetScale = 0.7;
        builder.host.showGameplayUi();
    }, 300);
    img.onerror = () => {
        console.error('Could not load custom planet', planet.name);
        isPlanetSwitching = false;
    };
    img.src = planet.image;
}

function replayCustomPlanet() {
    playCustomPlanet(activeCustomPlanet);
}

// ---------- Popups ----------

function refreshCustomPlanetsList() {
    const list = document.getElementById('custom-planets-list');
    list.textContent = '';
    if (customPlanets.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'custom-planets-empty';
        empty.textContent = builder.host.getTranslation('noCustomPlanets');
        list.appendChild(empty);
        return;
    }
    customPlanets.forEach(planet => {
        const item = document.createElement('div');
        item.className = 'custom-planet';

        const playBtn = document.createElement('button');
        playBtn.className = 'custom-planet-play';
        if (currentPlanet === 'custom' && planet === activeCustomPlanet) playBtn.classList.add('selected');
        const img = document.createElement('img');
        img.src = planet.image;
        img.alt = '';
        img.draggable = false;
        const name = document.createElement('span');
        name.textContent = planet.name.toUpperCase();
        playBtn.append(img, name);
        playBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            soundManager.play('sfx_ui_switch');
            builder.host.closeLevelSelect();
            playCustomPlanet(planet, true);
        });

        const deleteBtn = document.createElement('button');
        deleteBtn.className = 'custom-planet-delete';
        deleteBtn.innerHTML = uiIcon('close');
        deleteBtn.title = builder.host.getTranslation('yesDelete');
        deleteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            soundManager.play('sfx_ui_switch');
            builder.planetToDelete = planet;
            document.getElementById('delete-confirm-message').textContent =
                builder.host.getTranslation('deletePlanetWarnName').replace('{name}', () => planet.name.toUpperCase());
            document.getElementById('delete-confirm-popup-overlay').classList.add('show');
        });

        item.append(playBtn, deleteBtn);
        list.appendChild(item);
    });
}

function saveBuilderPlanet(typedName) {
    let name = typedName.trim() || getDefaultPlanetName();
    // Saving again under the same name updates that planet. Any other name that
    // is taken gets a number, so another planet is never overwritten.
    const updating = builder.draftName && name.toUpperCase() === builder.draftName.toUpperCase();
    if (!updating) name = getFreePlanetName(name);

    const planet = {
        name,
        size: customPlanetSize,
        hasCore: customPlanetHasCore,
        rotationSpeed: customPlanetRotationSpeed,
        image: exportPlanetImage()
    };
    const existing = updating ? findCustomPlanet(name) : null;
    const list = existing
        ? customPlanets.map(p => p === existing ? planet : p)
        : [...customPlanets, planet];
    if (!storeCustomPlanets(list)) {
        showUnlockNotification(builder.host.getTranslation('storageFull'));
        return;
    }
    if (existing && existing === activeCustomPlanet) activeCustomPlanet = planet;
    builder.draftName = name;
    showUnlockNotification(builder.host.getTranslation('planetSaved'));
}

function setupPlanetBuilder(host) {
    builder.host = host;
    loadCustomPlanets();

    const byId = id => document.getElementById(id);
    const onClick = (id, handler) => byId(id).addEventListener('click', (e) => {
        e.stopPropagation();
        soundManager.play('sfx_ui_switch');
        handler(e);
    });
    const show = id => byId(id).classList.add('show');
    const hide = id => byId(id).classList.remove('show');

    onClick('open-builder-btn', () => {
        host.closeLevelSelect();
        openPlanetBuilder();
    });
    onClick('builder-exit', closePlanetBuilder);

    // Tools
    const selectTool = (tool) => {
        builder.tool = tool;
        document.querySelectorAll('.builder-bar [data-tool]').forEach(b => {
            b.classList.toggle('selected', b.dataset.tool === tool);
        });
    };
    document.querySelectorAll('.builder-bar [data-tool]').forEach(btn => {
        btn.addEventListener('click', () => {
            soundManager.play('sfx_ui_switch');
            selectTool(btn.dataset.tool);
        });
    });
    const sizeButtons = document.querySelectorAll('.builder-bar [data-brush]');
    sizeButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            soundManager.play('sfx_ui_switch');
            builder.brushSize = Number(btn.dataset.brush);
            sizeButtons.forEach(b => b.classList.toggle('selected', b === btn));
        });
    });
    byId('builder-color').addEventListener('input', (e) => {
        builder.color = e.target.value;
        byId('builder-color-swatch').style.backgroundColor = builder.color;
        if (builder.tool === 'eraser') selectTool('brush');
    });

    // Planet properties
    const sizeSlider = byId('builder-size');
    sizeSlider.addEventListener('input', () => {
        builder.previewSize = Number(sizeSlider.value);
        byId('builder-size-value').textContent = sizeSlider.value + 'km';
    });
    sizeSlider.addEventListener('change', () => {
        builder.previewSize = null;
        resizeBuilderPlanet(Number(sizeSlider.value));
        builder.coreFlashUntil = Date.now() + 1500;
    });
    byId('builder-rotation').addEventListener('input', (e) => {
        customPlanetRotationSpeed = Number(e.target.value) / 25;
        byId('builder-rotation-value').textContent = customPlanetRotationSpeed.toFixed(1) + 'x';
    });
    byId('builder-core').addEventListener('change', (e) => {
        customPlanetHasCore = e.target.checked;
        builder.coreFlashUntil = Date.now() + 1500;
        initializePlanet();
        commitBuilderDrawing();
    });
    byId('builder-circle').addEventListener('change', (e) => {
        builder.enforceCircle = e.target.checked;
        if (builder.enforceCircle) builder.circleFlashUntil = Date.now() + 1500;
    });

    // Start over
    onClick('builder-clear', () => show('clear-confirm-popup-overlay'));
    onClick('clear-confirm-no', () => hide('clear-confirm-popup-overlay'));
    onClick('clear-confirm-yes', () => {
        hide('clear-confirm-popup-overlay');
        builder.draftName = '';
        hiddenCtx.clearRect(0, 0, hiddenCanvas.width, hiddenCanvas.height);
        initializePlanet();
        commitBuilderDrawing();
    });

    // Upload
    const uploadInput = byId('builder-upload-input');
    onClick('builder-upload', () => uploadInput.click());
    uploadInput.addEventListener('change', () => {
        if (uploadInput.files[0]) importPlanetImage(uploadInput.files[0]);
        uploadInput.value = ''; // so the same file can be picked again
    });

    // Save
    const nameInput = byId('planet-name-input');
    const confirmSave = () => {
        nameInput.blur();
        hide('name-popup-overlay');
        saveBuilderPlanet(nameInput.value);
    };
    onClick('builder-save', () => {
        nameInput.value = builder.draftName || getDefaultPlanetName();
        show('name-popup-overlay');
        nameInput.focus();
        nameInput.select();
    });
    onClick('name-popup-save', confirmSave);
    onClick('name-popup-cancel', () => {
        nameInput.blur();
        hide('name-popup-overlay');
    });
    nameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) confirmSave();
    });

    // Delete
    onClick('delete-confirm-no', () => hide('delete-confirm-popup-overlay'));
    onClick('delete-confirm-yes', () => {
        hide('delete-confirm-popup-overlay');
        const planet = builder.planetToDelete;
        builder.planetToDelete = null;
        if (!planet || !storeCustomPlanets(customPlanets.filter(p => p !== planet))) return;
        if (builder.draftName === planet.name) builder.draftName = '';
        refreshCustomPlanetsList();
    });
}
