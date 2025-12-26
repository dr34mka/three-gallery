(() => {
  const SHADERS = {
    vertex: `
      varying vec2 vUv;
      void main(){
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragment: `
      varying vec2 vUv;
      uniform sampler2D uTexture;
      void main(){
        vec3 texture = texture2D(uTexture, vUv).rgb;
        vec2 uv = vUv;
        uv *= 1.0 - uv.yx;
        float vig = uv.x * uv.y * 35.0;
        vig = pow(vig, 0.60);
        float alpha = mix(0.75, 1.0, vig);
        gl_FragColor = vec4(texture, alpha);
      }`,
  };

  const IMAGE_FIELD_CANDIDATES = [
    "image",
    "mainImage",
    "coverImage",
    "cover",
    "thumbnail",
    "projectCover",
    "preview",
    "featuredImage",
    "gallery",
    "lightbox",
  ];

  const URL_FIELD_CANDIDATES = [
    "url-2",
    "projectUrl",
    "link",
    "caseStudyUrl",
    "website",
    "ctaUrl",
  ];

  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
  const lerp = (start, end, t) => start + (end - start) * t;

  const easeInOutCubic = (t) => {
    const clamped = clamp(t, 0, 1);
    return clamped < 0.5
      ? 4 * clamped * clamped * clamped
      : 1 - Math.pow(-2 * clamped + 2, 3) * 0.5;
  };

  const normalizeAssetField = (value) => {
    if (!value) return "";
    if (typeof value === "string") return value;
    if (Array.isArray(value)) return normalizeAssetField(value[0]);
    if (typeof value === "object" && value.url) return value.url;
    return "";
  };

  const resolveImageUrl = (fieldData = {}) => {
    for (let i = 0; i < IMAGE_FIELD_CANDIDATES.length; i++) {
      const candidate = normalizeAssetField(fieldData[IMAGE_FIELD_CANDIDATES[i]]);
      if (candidate) return candidate;
    }
    if (Array.isArray(fieldData.images) && fieldData.images.length) {
      const asset = normalizeAssetField(fieldData.images[0]);
      if (asset) return asset;
    }
    return "";
  };

  const resolveProjectUrl = (fieldData = {}) => {
    for (let i = 0; i < URL_FIELD_CANDIDATES.length; i++) {
      const candidate = normalizeAssetField(fieldData[URL_FIELD_CANDIDATES[i]]);
      if (candidate) return candidate;
    }
    return "";
  };

  async function fetchCollectionItems(apiConfig = WEBFLOW_API) {
    try {
      if (!apiConfig || typeof apiConfig.getEndpoint !== "function") {
        throw new Error("Invalid API configuration");
      }

      const response = await fetch(apiConfig.getEndpoint(), {
        headers: {
          Authorization: `Bearer ${apiConfig.token}`,
          "accept-version": "2.0.0",
        },
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Webflow API ${response.status}: ${errorText}`);
      }

      const payload = await response.json();
      const rawItems = Array.isArray(payload.items) ? payload.items : [];

      const items = rawItems
        .map((item, index) => {
          const fieldData = item?.fieldData || {};
          const image = resolveImageUrl(fieldData);
          if (!image) return null;

          return {
            name: fieldData.name || item?.name || `Project ${index + 1}`,
            image,
            url: resolveProjectUrl(fieldData),
            index,
          };
        })
        .filter(Boolean);

      if (items.length === 0) {
        throw new Error("No valid items found in Webflow collection");
      }

      const orderedItems = items
        .slice()
        .reverse()
        .map((item, index) => ({ ...item, index }));

      return orderedItems;
    } catch (error) {
      throw error;
    }
  }

  class GalleryDataSource {
    constructor(apiConfig = WEBFLOW_API) {
      this.apiConfig = apiConfig;
    }
    async load() {
      return fetchCollectionItems(this.apiConfig);
    }
  }

  class ErrorOverlay {
    constructor() {
      this.element = null;
    }
    show(message) {
      if (this.element) this.element.remove();

      const errorDiv = document.createElement("div");
      errorDiv.style.cssText = `
        position: fixed;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        background: rgba(255, 255, 255, 0.95);
        color: #000;
        padding: 30px 40px;
        border-radius: 8px;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        font-size: 16px;
        max-width: 500px;
        text-align: center;
        z-index: 10001;
        box-shadow: 0 4px 20px rgba(0,0,0,0.3);
      `;

      errorDiv.innerHTML = `
        <div style="font-weight: 600; margin-bottom: 10px; font-size: 18px;">⚠️ Error Loading Gallery</div>
        <div style="margin-bottom: 20px;">${message}</div>
        <button style="
          background: #000;
          color: #fff;
          border: none;
          padding: 10px 24px;
          border-radius: 4px;
          cursor: pointer;
          font-size: 14px;
        ">Reload Page</button>
      `;

      const button = errorDiv.querySelector("button");
      if (button) {
        button.addEventListener("click", () => window.location.reload());
      }

      document.body.appendChild(errorDiv);
      this.element = errorDiv;
    }
  }

  class ScrollStrategy {
    attach() {}
    detach() {}
    update() {}
    hasActiveMomentum() {
      return false;
    }
  }

  class ManualScrollStrategy extends ScrollStrategy {
    constructor({
      container,
      config,
      scrollState,
      touchState,
      shouldUseGalleryScroll,
      canScrollFurther,
      isTouchDevice,
    }) {
      super();
      this.container = container;
      this.config = config;
      this.scroll = scrollState;
      this.touch = touchState;
      this.shouldUseGalleryScroll = shouldUseGalleryScroll;
      this.canScrollFurther = typeof canScrollFurther === "function" ? canScrollFurther : () => true;
      this.isTouchDevice = isTouchDevice;

      this.manual = { velocity: 0, touchY: 0 };
      this.touchScrollActive = false;

      this.handleWheel = this.onWheel.bind(this);
      this.handleTouchStart = this.onTouchStart.bind(this);
      this.handleTouchMove = this.onTouchMove.bind(this);
      this.handleTouchEnd = this.onTouchEnd.bind(this);
    }

    attach() {
      if (!this.container) return;

      this.container.addEventListener("wheel", this.handleWheel, { passive: false });
      this.container.addEventListener("touchstart", this.handleTouchStart, { passive: true });
      this.container.addEventListener("touchmove", this.handleTouchMove, { passive: false });
      this.container.addEventListener("touchend", this.handleTouchEnd, { passive: true });
      this.container.addEventListener("touchcancel", this.handleTouchEnd, { passive: true });
    }

    detach() {
      if (!this.container) return;

      this.container.removeEventListener("wheel", this.handleWheel);
      this.container.removeEventListener("touchstart", this.handleTouchStart);
      this.container.removeEventListener("touchmove", this.handleTouchMove);
      this.container.removeEventListener("touchend", this.handleTouchEnd);
      this.container.removeEventListener("touchcancel", this.handleTouchEnd);
    }

    hasActiveMomentum() {
      if (Math.abs(this.manual.velocity) <= 0.01) {
        this.manual.velocity = 0;
        return false;
      }
      const direction = Math.sign(this.manual.velocity);
      if (direction !== 0 && !this.canScrollFurther(direction)) {
        this.manual.velocity = 0;
        return false;
      }
      return true;
    }

    update() {
      if (!this.scroll) return;

      if (Math.abs(this.manual.velocity) < 0.001) {
        this.manual.velocity = 0;
        return;
      }

      this.scroll.target += this.manual.velocity;
      this.manual.velocity *= this.config.scroll.manualDecay;
      this.scroll.target = clamp(this.scroll.target, this.scroll.min, this.scroll.max);
    }

    onWheel(event) {
      if (!this.scroll) return;

      const scrollDirection =
        typeof this.config.scroll.direction === "number" ? this.config.scroll.direction : 1;

      const allowGalleryScroll = this.shouldUseGalleryScroll(event.clientX, event.clientY);
      const hasMomentum = this.hasActiveMomentum();

      if (!allowGalleryScroll && !hasMomentum) return;

      if (allowGalleryScroll) {
        const direction = Math.sign(event.deltaY || 0) * scrollDirection;
        if (direction !== 0 && !this.canScrollFurther(direction)) return;

        event.preventDefault();

        const delta = event.deltaY * this.config.scroll.wheelFactor * scrollDirection;
        this.manual.velocity += delta;
        this.manual.velocity = clamp(this.manual.velocity, -2, 2);
      }
    }

    onTouchStart(event) {
      const touchPoint = event.touches ? event.touches[0] : null;
      if (!touchPoint || !this.touch) return;

      this.touch.startX = touchPoint.clientX;
      this.touch.startY = touchPoint.clientY;
      this.touch.startTime = Date.now();
      this.touch.moved = false;

      const rect = this.container?.getBoundingClientRect();
      if (!rect) return;

      const containerX = touchPoint.clientX - rect.left;
      const containerY = touchPoint.clientY - rect.top;
      const isInsideContainer =
        containerX >= 0 && containerY >= 0 && containerX <= rect.width && containerY <= rect.height;

      if (!isInsideContainer) {
        this.touchScrollActive = false;
        return;
      }

      const hasActiveScroll = this.hasActiveMomentum();
      if (hasActiveScroll) {
        this.touchScrollActive = true;
        this.manual.touchY = touchPoint.clientY;
        return;
      }

      this.touchScrollActive = this.shouldUseGalleryScroll(touchPoint.clientX, touchPoint.clientY);
      if (!this.touchScrollActive) return;

      this.manual.touchY = touchPoint.clientY;
      this.manual.velocity = 0;
    }

    onTouchMove(event) {
      const touchPoint = event.touches ? event.touches[0] : null;
      if (!touchPoint || !this.touch) return;

      const dx = touchPoint.clientX - this.touch.startX;
      const dy = touchPoint.clientY - this.touch.startY;
      const distance = Math.sqrt(dx * dx + dy * dy);
      if (distance > 10) this.touch.moved = true;

      if (!this.touchScrollActive) return;

      const rect = this.container?.getBoundingClientRect();
      if (!rect) {
        this.touchScrollActive = false;
        return;
      }

      const containerX = touchPoint.clientX - rect.left;
      const containerY = touchPoint.clientY - rect.top;
      const isInsideContainer =
        containerX >= 0 && containerY >= 0 && containerX <= rect.width && containerY <= rect.height;

      if (!isInsideContainer) {
        this.touchScrollActive = false;
        return;
      }

      const scrollDirection =
        typeof this.config.scroll.direction === "number" ? this.config.scroll.direction : 1;

      const delta = (touchPoint.clientY - this.manual.touchY) * scrollDirection;
      const direction = Math.sign(delta || 0);

      if (direction !== 0 && !this.canScrollFurther(direction)) {
        this.touchScrollActive = false;
        return;
      }

      event.preventDefault();
      this.manual.velocity = delta * this.config.scroll.touchFactor;
      this.manual.touchY = touchPoint.clientY;
    }

    onTouchEnd() {
      this.touchScrollActive = false;
      if (this.touch) this.touch.moved = false;
    }
  }

  class GalleryRenderer {
    constructor({ container, cursorText, textureCache, config, interactionOwner }) {
      this.container = container;
      this.cursorText = cursorText;
      this.textureCache = textureCache;
      this.config = config;
      this.owner = interactionOwner;

      this.scene = null;
      this.camera = null;
      this.renderer = null;
      this.geometries = null;

      this.artworks = [];
      this.interaction = null;

      this.tempVector = new THREE.Vector3();
    }

    async initialize(collectionItems) {
      if (!this.container) throw new Error("Renderer container not found");
      this.setupThree();
      await this.prepareArtworks(collectionItems);
      this.setupInteraction();
    }

    setupThree() {
      this.scene = new THREE.Scene();

      const { fov, near, far, position, lookAt } = this.config.camera;
      const rect = this.container.getBoundingClientRect();
      const width = rect.width || window.innerWidth;
      const height = rect.height || window.innerHeight;

      this.camera = new THREE.PerspectiveCamera(fov, width / height, near, far);
      this.camera.position.set(...position);
      this.camera.lookAt(new THREE.Vector3(...lookAt));

      this.renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
        depth: true,
      });

      this.renderer.setSize(width, height);
      this.renderer.setPixelRatio(window.devicePixelRatio);
      this.renderer.setClearColor(0x000000, 1);
      this.renderer.sortObjects = true;

      this.container.appendChild(this.renderer.domElement);

      const directionalLight = new THREE.DirectionalLight(0xffffff, 1);
      directionalLight.position.set(0, 25, 50);
      this.scene.add(directionalLight);

      const ambientLight = new THREE.AmbientLight(0xffffff, 1.5);
      this.scene.add(ambientLight);

      this.geometries = {
        texture: new THREE.PlaneGeometry(1, 1),
        hit: new THREE.PlaneGeometry(1, 1),
      };
    }

    async prepareArtworks(collectionItems) {
      if (!Array.isArray(collectionItems) || !collectionItems.length) {
        throw new Error("No artworks available");
      }

      const assets = await this.textureCache.loadAll(collectionItems);
      const total = assets.length;

      this.artworks = assets
        .sort((a, b) => a.index - b.index)
        .map(({ texture, index, name, url }) => {
          const artwork = new Artwork({
            texture,
            title: name || `Project ${index + 1}`,
            url,
            config: this.config,
            geometries: this.geometries,
          });

          artwork.setIndex(index, total, this.config.spacing);
          this.scene.add(artwork.group);
          return artwork;
        });
    }

    setupInteraction() {
      if (!this.camera || !this.artworks.length) return;
      this.interaction = new InteractionLayer(
        this.camera,
        this.artworks,
        this.cursorText,
        this.container,
        this.owner
      );
      this.scene.updateMatrixWorld(true);
      this.interaction.updateScreenBounds();
    }

    computeScrollExtents(scrollScale) {
      if (
        !this.artworks.length ||
        !Number.isFinite(scrollScale) ||
        Math.abs(scrollScale) < 1e-6
      ) {
        return {
          scrollMin: 0,
          scrollMax: 0,
          scrollDefault: 0,
          firstValue: 0,
          lastValue: 0,
          verticalStart: 0,
          verticalEnd: 0,
        };
      }

      const deviceType = getDeviceType();
      const offsets = this.config.edgeOffsets[deviceType];

      const firstArtwork = this.artworks[0];
      const lastArtwork = this.artworks[this.artworks.length - 1];

      const firstSolution = this.solveAnchorPosition(firstArtwork, offsets.first);
      const lastSolution = this.solveAnchorPosition(lastArtwork, offsets.last);

      const scrollFirst = -firstSolution.track / scrollScale;
      const scrollLast = -lastSolution.track / scrollScale;

      return {
        scrollMin: Math.min(scrollFirst, scrollLast),
        scrollMax: Math.max(scrollFirst, scrollLast),
        scrollDefault: scrollLast,
        firstValue: scrollFirst,
        lastValue: scrollLast,
        verticalStart: firstSolution.vertical,
        verticalEnd: lastSolution.vertical,
      };
    }

    applyImmediateOffset(trackOffset, verticalOffset) {
      this.artworks.forEach((art) => art.setImmediateOffset(trackOffset, verticalOffset));
    }

    renderFrame({ trackOffset, verticalOffset, scrollDelta }) {
      this.artworks.forEach((art) => art.update(trackOffset, verticalOffset));
      this.scene.updateMatrixWorld(true);

      if (this.interaction) {
        if (scrollDelta > 0.01 || this.interaction.hovered) {
          this.interaction.markBoundsDirty();
        }
        this.interaction.updateScreenBounds();
        this.interaction.refreshHoverState();
      }

      this.renderer.render(this.scene, this.camera);
    }

    resize() {
      if (!this.renderer || !this.camera || !this.container) return;

      const rect = this.container.getBoundingClientRect();
      const width = rect.width || 1;
      const height = rect.height || 1;

      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(width, height);

      this.artworks.forEach((art) => art.applyScale());
      if (this.interaction) this.interaction.markBoundsDirty();
    }

    startAnimationLoop(callback) {
      if (this.renderer) this.renderer.setAnimationLoop(callback);
    }

    stopAnimationLoop() {
      if (this.renderer) this.renderer.setAnimationLoop(null);
    }

    getInteractionLayer() {
      return this.interaction;
    }

    projectedScreenPosition(artwork, trackOffset, verticalOffset = 0) {
      if (!artwork) return { x: 0.5, y: 0.5 };

      const point = this.tempVector.set(artwork.baseX + trackOffset, verticalOffset, 0);
      point.project(this.camera);

      const x = Number.isFinite(point.x) ? (point.x + 1) * 0.5 : point.x > 0 ? 1 : 0;
      const y = Number.isFinite(point.y) ? (1 - point.y) * 0.5 : point.y > 0 ? 0 : 1;

      return { x: clamp(x, 0, 1), y: clamp(y, 0, 1) };
    }

    findOffsetForRatio(artwork, ratio, verticalOffset = 0) {
      if (!artwork) return 0;

      const targetRatio = clamp(ratio, 0, 1);
      const firstBase = this.artworks[0].baseX;
      const lastBase = this.artworks[this.artworks.length - 1].baseX;
      const span = Math.abs(lastBase - firstBase) + this.config.spacing * 4;

      let minOffset = -span;
      let maxOffset = span;

      const ratioMin = this.projectedScreenPosition(artwork, minOffset, verticalOffset).x;
      const ratioMax = this.projectedScreenPosition(artwork, maxOffset, verticalOffset).x;

      const increasing = ratioMin < ratioMax;
      const lowRatio = Math.min(ratioMin, ratioMax);
      const highRatio = Math.max(ratioMin, ratioMax);

      if (targetRatio <= lowRatio) return increasing ? minOffset : maxOffset;
      if (targetRatio >= highRatio) return increasing ? maxOffset : minOffset;

      for (let i = 0; i < 32; i++) {
        const mid = 0.5 * (minOffset + maxOffset);
        const midRatio = this.projectedScreenPosition(artwork, mid, verticalOffset).x;

        if ((increasing && midRatio < targetRatio) || (!increasing && midRatio > targetRatio)) {
          minOffset = mid;
        } else {
          maxOffset = mid;
        }
      }

      return 0.5 * (minOffset + maxOffset);
    }

    findVerticalOffsetForRatio(artwork, trackOffset, ratio = 0.5) {
      if (!artwork) return 0;

      const target = clamp(ratio, 0, 1);
      let minOffset = -5;
      let maxOffset = 5;

      const evaluate = (value) => this.projectedScreenPosition(artwork, trackOffset, value).y;

      let minRatio = evaluate(minOffset);
      let maxRatio = evaluate(maxOffset);

      let iterations = 0;
      while (
        (target < Math.min(minRatio, maxRatio) || target > Math.max(minRatio, maxRatio)) &&
        iterations < 8
      ) {
        const expandFactor = (maxOffset - minOffset) * 1.5 + 1;
        if (target < Math.min(minRatio, maxRatio)) {
          minOffset -= expandFactor;
          minRatio = evaluate(minOffset);
        } else {
          maxOffset += expandFactor;
          maxRatio = evaluate(maxOffset);
        }
        iterations++;
      }

      const increasing = minRatio < maxRatio;
      const low = Math.min(minRatio, maxRatio);
      const high = Math.max(minRatio, maxRatio);

      if (target <= low) return increasing ? minOffset : maxOffset;
      if (target >= high) return increasing ? maxOffset : minOffset;

      for (let i = 0; i < 40; i++) {
        const mid = 0.5 * (minOffset + maxOffset);
        const midRatio = evaluate(mid);

        if ((increasing && midRatio < target) || (!increasing && midRatio > target)) {
          minOffset = mid;
          minRatio = midRatio;
        } else {
          maxOffset = mid;
          maxRatio = midRatio;
        }
      }

      return 0.5 * (minOffset + maxOffset);
    }

    solveAnchorPosition(artwork, target) {
      if (!artwork) return { track: 0, vertical: 0 };

      const desired = { x: clamp(target?.x ?? 0.5, 0, 1), y: clamp(target?.y ?? 0.5, 0, 1) };

      let vertical = 0;
      let track = 0;

      for (let i = 0; i < 6; i++) {
        track = this.findOffsetForRatio(artwork, desired.x, vertical);
        vertical = this.findVerticalOffsetForRatio(artwork, track, desired.y);
      }

      return { track, vertical };
    }

    destroy() {
      if (this.interaction) {
        this.interaction.destroy();
        this.interaction = null;
      }

      if (this.artworks.length) {
        this.artworks.forEach((art) => {
          if (art.textureMaterial) art.textureMaterial.dispose();
          if (art.hitMaterial) art.hitMaterial.dispose();
          if (art.uniforms?.uTexture?.value) art.uniforms.uTexture.value.dispose();
          if (art.group && art.group.parent) art.group.parent.remove(art.group);
        });
        this.artworks = [];
      }

      if (this.geometries) {
        if (this.geometries.texture) this.geometries.texture.dispose();
        if (this.geometries.hit) this.geometries.hit.dispose();
        this.geometries = null;
      }

      if (this.renderer) {
        this.stopAnimationLoop();
        this.renderer.dispose();
        if (this.renderer.domElement && this.renderer.domElement.parentNode) {
          this.renderer.domElement.remove();
        }
        this.renderer = null;
      }

      if (this.scene) {
        this.scene.clear();
        this.scene = null;
      }

      this.camera = null;
    }
  }

  function getDeviceType() {
    const width = window.innerWidth;
    if (width < CONFIG.breakpoints.mobile) return "mobile";
    if (width < CONFIG.breakpoints.tablet) return "tablet";
    return "desktop";
  }

  function isTouchDevice() {
    return "ontouchstart" in window || navigator.maxTouchPoints > 0;
  }

  function isSafariBrowser() {
    if (typeof navigator === "undefined") return false;
    return /^((?!chrome|android).)*safari/i.test(navigator.userAgent);
  }

  function isIosDevice() {
    if (typeof navigator === "undefined") return false;
    return /iP(ad|hone|od)/i.test(navigator.userAgent);
  }

  class TextureCache {
    constructor() {
      this.loader = new THREE.TextureLoader();
      if (typeof this.loader.setCrossOrigin === "function") this.loader.setCrossOrigin("anonymous");
    }

    loadAll(items) {
      return Promise.all(items.map((item, index) => this.load(item, index)));
    }

    load(item, fallbackIndex) {
      const normalized = this.normalizeItem(item, fallbackIndex);

      return new Promise((resolve, reject) => {
        this.loader.load(
          normalized.image,
          (texture) => {
            texture.flipY = true;
            texture.minFilter = THREE.LinearMipmapLinearFilter;
            texture.magFilter = THREE.LinearFilter;
            texture.generateMipmaps = true;
            texture.needsUpdate = true;

            resolve({
              texture,
              name: normalized.name,
              url: normalized.url,
              index: normalized.index,
            });
          },
          undefined,
          (error) => reject(error)
        );
      });
    }

    normalizeItem(item, fallbackIndex) {
      if (typeof item === "string") {
        const isAbsolute = /^https?:\/\//i.test(item) || item.startsWith("./");
        return {
          image: isAbsolute ? item : `./images/${item}`,
          name: `Project ${fallbackIndex + 1}`,
          url: "",
          index: fallbackIndex,
        };
      }

      const image = item?.image || "";
      const resolvedImage =
        /^https?:\/\//i.test(image) || image.startsWith("./") ? image : `./images/${image}`;

      return {
        image: resolvedImage,
        name: item?.name || `Project ${fallbackIndex + 1}`,
        url: item?.url || "",
        index: typeof item?.index === "number" ? item.index : fallbackIndex,
      };
    }
  }

  class Artwork {
    constructor({ texture, title, url, config, geometries }) {
      this.config = config;
      this.title = title;
      this.url = url || "";

      this.group = new THREE.Group();
      this.uniforms = { uTexture: { value: texture } };

      this.textureMaterial = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: true,
        depthTest: true,
        vertexShader: SHADERS.vertex,
        fragmentShader: SHADERS.fragment,
        uniforms: this.uniforms,
      });

      this.textureMesh = new THREE.Mesh(geometries.texture, this.textureMaterial);
      this.textureMesh.position.set(0, 0, -0.01);
      this.textureMesh.rotation.y = -Math.PI / 2;
      this.textureMesh.renderOrder = 1;
      this.group.add(this.textureMesh);

      this.hitMaterial = new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0,
        depthWrite: false,
        depthTest: true,
        side: THREE.DoubleSide,
      });

      this.hitMesh = new THREE.Mesh(geometries.hit, this.hitMaterial);
      this.hitMesh.position.set(0, 0, 0);
      this.hitMesh.rotation.y = -Math.PI / 2;
      this.hitMesh.renderOrder = 0;
      this.hitMesh.userData.artwork = this;
      this.group.add(this.hitMesh);

      this.restZ = this.textureMesh.position.z;
      this.targetZ = this.restZ;

      this.baseX = 0;
      this.applyScale();
    }

    computeScale() {
      const texture = this.uniforms.uTexture.value;
      if (!texture || !texture.image) return { width: 1, height: 1 };

      const aspect = texture.image.width / texture.image.height;
      const deviceType = getDeviceType();
      const baseScale = this.config.scale[deviceType];

      return { width: baseScale * aspect, height: baseScale };
    }

    applyScale() {
      const { width, height } = this.computeScale();
      this.textureMesh.scale.set(width, height, 1);
      this.hitMesh.scale.set(width * 1.05, height * 1.05, 1);
    }

    setIndex(index, total, spacing) {
      this.baseX = (index - total / 2) * spacing;
      this.group.position.x = this.baseX;
    }

    setImmediateOffset(trackOffset, verticalOffset = 0) {
      this.group.position.x = this.baseX + trackOffset;
      this.group.position.y = verticalOffset;
    }

    setHoverState(active) {
      if (isTouchDevice()) this.targetZ = this.restZ;
      else this.targetZ = active ? this.restZ + this.config.hoverOffset : this.restZ;
      this.textureMesh.renderOrder = active ? 10 : 1;
    }

    update(trackOffset, verticalOffset = 0) {
      this.group.position.x = this.baseX + trackOffset;
      this.group.position.y = verticalOffset;

      this.textureMesh.position.z = lerp(this.textureMesh.position.z, this.targetZ, 0.15);
    }

    getHitMesh() {
      return this.hitMesh;
    }

    getTitle() {
      return this.title;
    }

    getHoverProgress() {
      if (!this.config.hoverOffset) return 0;
      const delta = this.textureMesh.position.z - this.restZ;
      const normalized = delta / this.config.hoverOffset;
      return clamp(normalized, 0, 1);
    }
  }

  class InteractionLayer {
    constructor(camera, artworks, cursorEl, container, app) {
      this.camera = camera;
      this.artworks = artworks;
      this.cursorEl = cursorEl;
      this.cursorCircle = document.getElementById("cursor-circle");
      this.container = container;
      this.app = app;

      this.raycaster = new THREE.Raycaster();
      this.pointer = new THREE.Vector2();
      this.pointerPx = { x: window.innerWidth * 0.5, y: window.innerHeight * 0.5 };
      this.pointerInitialized = false;

      this.hovered = null;

      this.boundsMarginPx = 16;
      this.hoverMarginBoostPx = 32;
      this.lastPointerMoveTime = 0;
      this.pointerMoveThrottle = 16;
      this.boundsDirty = true;

      this.handleMove = this.onPointerMove.bind(this);
      this.handleClick = this.onClick.bind(this);
      this.handleTap = this.onTap.bind(this);
      this.handleLeave = this.onPointerLeave.bind(this);
      this.handleScroll = this.onScroll.bind(this);

      this.screenBounds = new Map();

      this.hitMeshes = this.artworks.map((art) => art.getHitMesh()).filter(Boolean);

      this.tempCorner = new THREE.Vector3();
      this.projectedCorner = new THREE.Vector3();

      if (this.container) {
        this.container.addEventListener("mousemove", this.handleMove);
        this.container.addEventListener("click", this.handleClick);
        this.container.addEventListener("touchend", this.handleTap, { passive: true });
        this.container.addEventListener("mouseleave", this.handleLeave);
      }

      window.addEventListener("scroll", this.handleScroll, { passive: true });
    }

    markBoundsDirty() {
      this.boundsDirty = true;
    }

    getActiveMargin(artwork, multiplier = 1) {
      if (!artwork) return this.boundsMarginPx * multiplier;
      const progress = typeof artwork.getHoverProgress === "function" ? artwork.getHoverProgress() : 0;
      const baseMargin = this.boundsMarginPx * multiplier;
      const boostMargin = this.hoverMarginBoostPx * progress;
      return baseMargin + boostMargin;
    }

    updateScreenBounds(force = false) {
      if (!this.camera || !this.container) return;
      if (!force && !this.boundsDirty) return;
      this.boundsDirty = false;

      const rect = this.container.getBoundingClientRect();
      const viewportWidth = Math.max(rect.width, 1);
      const viewportHeight = Math.max(rect.height, 1);

      this.artworks.forEach((art) => {
        const textureMesh = art.textureMesh;
        if (!textureMesh) {
          this.screenBounds.delete(art);
          return;
        }

        const matrixWorld = textureMesh.matrixWorld;

        let minPxX = Infinity;
        let maxPxX = -Infinity;
        let minPxY = Infinity;
        let maxPxY = -Infinity;

        const geom = textureMesh.geometry || {};
        const params = geom.parameters || {};
        const baseW = typeof params.width === "number" ? params.width : 1;
        const baseH = typeof params.height === "number" ? params.height : 1;

        const halfW = baseW * (textureMesh.scale?.x ?? 1) * 0.5;
        const halfH = baseH * (textureMesh.scale?.y ?? 1) * 0.5;

        const corners = [
          [-halfW, -halfH, 0],
          [halfW, -halfH, 0],
          [halfW, halfH, 0],
          [-halfW, halfH, 0],
        ];

        for (let i = 0; i < corners.length; i++) {
          const corner = corners[i];
          this.tempCorner.set(corner[0], corner[1], corner[2]);
          this.tempCorner.applyMatrix4(matrixWorld);

          this.projectedCorner.copy(this.tempCorner).project(this.camera);

          const pixelX = (this.projectedCorner.x + 1) * 0.5 * viewportWidth;
          const pixelY = (1 - (this.projectedCorner.y + 1) * 0.5) * viewportHeight;

          minPxX = Math.min(minPxX, pixelX);
          maxPxX = Math.max(maxPxX, pixelX);
          minPxY = Math.min(minPxY, pixelY);
          maxPxY = Math.max(maxPxY, pixelY);
        }

        const containerRect = this.container.getBoundingClientRect();
        minPxX += containerRect.left;
        maxPxX += containerRect.left;
        minPxY += containerRect.top;
        maxPxY += containerRect.top;

        this.screenBounds.set(art, { minX: minPxX, maxX: maxPxX, minY: minPxY, maxY: maxPxY });
      });
    }

    isPointerInsideBounds(bounds, margin = 0) {
      if (!bounds) return false;
      return (
        this.pointerPx.x >= bounds.minX - margin &&
        this.pointerPx.x <= bounds.maxX + margin &&
        this.pointerPx.y >= bounds.minY - margin &&
        this.pointerPx.y <= bounds.maxY + margin
      );
    }

    pickArtworkByBounds() {
      let bestArtwork = null;
      let smallestDistance = Infinity;
      const expandedMargin = this.boundsMarginPx * 1.5;

      if (this.hovered) {
        const hoveredBounds = this.screenBounds.get(this.hovered);
        if (hoveredBounds) {
          const activeMargin = this.getActiveMargin(this.hovered, 2.5);
          if (this.isPointerInsideBounds(hoveredBounds, activeMargin)) return this.hovered;
        }
      }

      this.screenBounds.forEach((bounds, artwork) => {
        if (!bounds) return;
        const margin = artwork === this.hovered ? this.getActiveMargin(artwork, 2.0) : expandedMargin;
        if (!this.isPointerInsideBounds(bounds, margin)) return;

        const centerX = (bounds.minX + bounds.maxX) * 0.5;
        const centerY = (bounds.minY + bounds.maxY) * 0.5;

        const dx = this.pointerPx.x - centerX;
        const dy = this.pointerPx.y - centerY;
        const distance = dx * dx + dy * dy;

        if (distance < smallestDistance) {
          smallestDistance = distance;
          bestArtwork = artwork;
        }
      });

      return bestArtwork;
    }

    resolveHoverCandidate(intersects) {
      if (this.hovered) {
        const hoveredBounds = this.screenBounds.get(this.hovered);
        const stickyMargin = this.getActiveMargin(this.hovered, 3.5);
        if (this.isPointerInsideBounds(hoveredBounds, stickyMargin)) return this.hovered;
      }

      const intersectedArtwork = intersects[0]?.object?.userData?.artwork ?? null;
      if (intersectedArtwork) return intersectedArtwork;

      const fallbackByBounds = this.pickArtworkByBounds();
      if (fallbackByBounds) return fallbackByBounds;

      return null;
    }

    applyHoverVisuals() {
      if (!this.cursorEl) return;

      if (this.hovered) {
        this.hovered.setHoverState(true);
        this.cursorEl.textContent = this.hovered.getTitle();
        this.cursorEl.classList.add("visible");

        document.body.classList.add("hovering-project");

        if (this.container) {
          const preventScroll = this.app?.shouldPreventPageScroll?.() !== false;
          if (preventScroll) this.container.setAttribute("data-lenis-prevent", "");
          else this.container.removeAttribute("data-lenis-prevent");
        }

        if (this.cursorCircle) this.cursorCircle.classList.add("visible");
      } else {
        this.hovered?.setHoverState(false);
        this.cursorEl.textContent = "";
        this.cursorEl.classList.remove("visible");

        document.body.classList.remove("hovering-project");

        if (this.container) this.container.removeAttribute("data-lenis-prevent");
        if (this.cursorCircle) this.cursorCircle.classList.remove("visible");
      }
    }

    resetPointerState() {
      if (isTouchDevice()) return;

      if (this.hovered) {
        this.hovered.setHoverState(false);
        this.hovered = null;
      }

      if (this.cursorEl) {
        this.cursorEl.textContent = "";
        this.cursorEl.classList.remove("visible");
      }

      document.body.classList.remove("hovering-project");
      if (this.container) this.container.removeAttribute("data-lenis-prevent");
      if (this.cursorCircle) this.cursorCircle.classList.remove("visible");
    }

    refreshHoverState() {
      if (!this.pointerInitialized || isTouchDevice()) return;

      this.raycaster.setFromCamera(this.pointer, this.camera);
      const intersects = this.raycaster.intersectObjects(this.hitMeshes, false);

      const nextHover = this.resolveHoverCandidate(intersects);

      if (nextHover !== this.hovered) {
        if (this.hovered) this.hovered.setHoverState(false);
        this.hovered = nextHover;
        this.markBoundsDirty();
      }

      this.applyHoverVisuals();
    }

    onPointerMove(event) {
      if (!this.cursorEl || isTouchDevice() || !this.container) return;

      const rect = this.container.getBoundingClientRect();
      const containerX = event.clientX - rect.left;
      const containerY = event.clientY - rect.top;

      this.pointerInitialized = true;
      this.pointerPx.x = event.clientX;
      this.pointerPx.y = event.clientY;

      if (this.cursorCircle) {
        this.cursorCircle.style.left = `${event.clientX}px`;
        this.cursorCircle.style.top = `${event.clientY}px`;
      }

      this.cursorEl.style.left = `${event.clientX}px`;
      this.cursorEl.style.top = `${event.clientY}px`;

      const containerWidth = rect.width || 1;
      const containerHeight = rect.height || 1;

      this.pointer.x = (containerX / containerWidth) * 2 - 1;
      this.pointer.y = -(containerY / containerHeight) * 2 + 1;

      const now = performance.now();
      if (now - this.lastPointerMoveTime < this.pointerMoveThrottle) return;
      this.lastPointerMoveTime = now;

      this.raycaster.setFromCamera(this.pointer, this.camera);
      const intersects = this.raycaster.intersectObjects(this.hitMeshes, false);

      const nextHover = this.resolveHoverCandidate(intersects);
      if (nextHover !== this.hovered) {
        if (this.hovered) this.hovered.setHoverState(false);
        this.hovered = nextHover;
        this.markBoundsDirty();
      }

      this.applyHoverVisuals();
    }

    onPointerLeave() {
      this.pointerInitialized = false;
      this.resetPointerState();
    }

    onScroll() {
      if (isTouchDevice() || !this.container) return;

      const rect = this.container.getBoundingClientRect();
      const inside =
        this.pointerPx.x >= rect.left &&
        this.pointerPx.x <= rect.right &&
        this.pointerPx.y >= rect.top &&
        this.pointerPx.y <= rect.bottom;

      if (!inside) this.resetPointerState();
    }

    onClick(event) {
      if (!this.camera || isTouchDevice()) return;

      const rect = this.container.getBoundingClientRect();
      const containerX = event.clientX - rect.left;
      const containerY = event.clientY - rect.top;

      const containerWidth = rect.width || 1;
      const containerHeight = rect.height || 1;

      this.pointer.x = (containerX / containerWidth) * 2 - 1;
      this.pointer.y = -(containerY / containerHeight) * 2 + 1;

      this.raycaster.setFromCamera(this.pointer, this.camera);
      const intersects = this.raycaster.intersectObjects(this.hitMeshes, false);

      const clicked = this.resolveHoverCandidate(intersects);
      if (clicked && clicked.url) window.location.href = clicked.url;
    }

    onTap(event) {
      if (!this.camera || !isTouchDevice()) return;

      const touch = event.changedTouches[0];
      if (!touch) return;

      if (this.app && this.app.touch) {
        const touchDuration = Date.now() - this.app.touch.startTime;
        const dx = touch.clientX - this.app.touch.startX;
        const dy = touch.clientY - this.app.touch.startY;
        const distance = Math.sqrt(dx * dx + dy * dy);

        if (this.app.touch.moved || distance > 10 || touchDuration > 500) return;
      }

      const rect = this.container.getBoundingClientRect();
      const containerX = touch.clientX - rect.left;
      const containerY = touch.clientY - rect.top;

      const containerWidth = rect.width || 1;
      const containerHeight = rect.height || 1;

      this.pointer.x = (containerX / containerWidth) * 2 - 1;
      this.pointer.y = -(containerY / containerHeight) * 2 + 1;

      this.raycaster.setFromCamera(this.pointer, this.camera);
      const intersects = this.raycaster.intersectObjects(this.hitMeshes, false);

      const clicked = this.resolveHoverCandidate(intersects);
      if (clicked && clicked.url) window.location.href = clicked.url;
    }

    isPointerOverArtwork(clientX, clientY) {
      if (!this.camera || !this.container) return false;

      const rect = this.container.getBoundingClientRect();
      const containerWidth = rect.width || 1;
      const containerHeight = rect.height || 1;

      const containerX = clientX - rect.left;
      const containerY = clientY - rect.top;

      if (containerX < 0 || containerY < 0 || containerX > containerWidth || containerY > containerHeight) {
        return false;
      }

      this.pointerPx.x = clientX;
      this.pointerPx.y = clientY;

      if (this.screenBounds.size === 0) this.updateScreenBounds(true);

      if (this.hovered) {
        const hoveredBounds = this.screenBounds.get(this.hovered);
        const activeMargin = this.getActiveMargin(this.hovered, 2.0);
        if (this.isPointerInsideBounds(hoveredBounds, activeMargin)) return true;
      }

      const artworkByBounds = this.pickArtworkByBounds();
      if (artworkByBounds) return true;

      this.pointer.x = (containerX / containerWidth) * 2 - 1;
      this.pointer.y = -(containerY / containerHeight) * 2 + 1;

      this.raycaster.setFromCamera(this.pointer, this.camera);
      const intersects = this.raycaster.intersectObjects(this.hitMeshes, false);
      return Boolean(this.resolveHoverCandidate(intersects));
    }

    destroy() {
      if (this.container) {
        this.container.removeEventListener("mousemove", this.handleMove);
        this.container.removeEventListener("click", this.handleClick);
        this.container.removeEventListener("touchend", this.handleTap);
        this.container.removeEventListener("mouseleave", this.handleLeave);
      }
      window.removeEventListener("scroll", this.handleScroll);

      this.screenBounds.clear();
      this.hitMeshes = [];
      this.artworks = [];
      this.hovered = null;
    }
  }

  class SceneApp {
    constructor(options = {}) {
      this.container = document.getElementById("canvas-container");
      this.cursorText = document.getElementById("cursor-text");

      this.textureCache = new TextureCache();

      this.scroll = {
        current: 0,
        target: 0,
        min: 0,
        max: 0,
        range: 0,
        scale: 1,
        default: 0,
        firstValue: 0,
        lastValue: 0,
      };

      this.vertical = { start: 0, end: 0 };

      this.touch = { startX: 0, startY: 0, startTime: 0, moved: false };

      this.initialized = false;

      this.handleResize = () => this.scheduleResize();
      this.animate = this.animate.bind(this);

      this.collectionItems = [];

      this.resizeDebounceTimeout = null;
      this.resizeDebounceDelay = 140;

      this.isIosSafari = isSafariBrowser() && isIosDevice();

      this.dataSource = options.dataSource || new GalleryDataSource(WEBFLOW_API);
      this.errorOverlay = options.errorOverlay || new ErrorOverlay();

      this.rendererController = new GalleryRenderer({
        container: this.container,
        cursorText: this.cursorText,
        textureCache: this.textureCache,
        config: CONFIG,
        interactionOwner: this,
      });

      this.scrollStrategy = null;
      this.interaction = null;

      this.preventPageScroll = true;

      const introConfig = CONFIG.introShowcase || {};
      this.introShowcase = {
        active: false,
        completed: false,
        from: 0,
        to: 0,
        startTime: 0,
        delay: typeof introConfig.delay === "number" ? introConfig.delay : 900,
        duration: Math.max(introConfig.duration || 9000, 1000),
        cancelOnInput: introConfig.cancelOnInput !== false,
      };

      /* ✅ NEW: stack-drop intro state (быстро сверху вниз) */
      const dropConfig = CONFIG.introStackDrop || {};
      this.stackDrop = {
        active: false,
        completed: false,
        startTime: 0,
        delay: typeof dropConfig.delay === "number" ? dropConfig.delay : 80,
        duration: Math.max(dropConfig.duration || 280, 120),
        startYOffset: typeof dropConfig.startYOffset === "number" ? dropConfig.startYOffset : 2.6,
        overshoot: typeof dropConfig.overshoot === "number" ? dropConfig.overshoot : 0.12,
        y: 0,
        cancelOnInput: dropConfig.cancelOnInput !== false,
      };
      this._cancelStackDrop = null;

      this.introInputEvents = [
        { name: "wheel", options: { passive: true } },
        { name: "touchstart", options: { passive: true } },
        { name: "mousedown", options: { passive: true } },
        { name: "keydown", options: false },
      ];

      this.handleUserInterrupt = null;
    }

    async init() {
      if (this.initialized || typeof THREE === "undefined") return;
      this.initialized = true;

      try {
        await this.loadCollectionItems();
        await this.rendererController.initialize(this.collectionItems);

        this.interaction = this.rendererController.getInteractionLayer();
        this.setupScrollHandling();

        this.scheduleResize({ immediate: true });

        if (this.container && typeof ResizeObserver !== "undefined") {
          this.resizeObserver = new ResizeObserver(() => this.scheduleResize());
          this.resizeObserver.observe(this.container);
        } else if (this.container) {
          window.addEventListener("resize", this.handleResize);
        }

        this.rendererController.startAnimationLoop(this.animate);

        // ❗ твой showcase оставляем как есть
        this.startIntroShowcase();

        // ✅ старт “прилёта стопки”
        this.startStackDrop();
      } catch (error) {
        this.errorOverlay.show("Failed to initialize gallery. Please refresh the page.");
      }
    }

    async loadCollectionItems() {
      try {
        this.collectionItems = await this.dataSource.load();
      } catch (error) {
        this.errorOverlay.show("Failed to load gallery items. Please check your internet connection and try again.");
        throw error;
      }
    }

    setupScrollHandling() {
      this.useManualScroll = true;
      if (!this.container) return;

      this.scrollStrategy = new ManualScrollStrategy({
        container: this.container,
        config: CONFIG,
        scrollState: this.scroll,
        touchState: this.touch,
        shouldUseGalleryScroll: this.shouldUseGalleryScroll.bind(this),
        canScrollFurther: this.canScrollFurther.bind(this),
        isTouchDevice: isTouchDevice,
      });

      this.scrollStrategy.attach();
    }

    shouldPreventPageScroll() {
      return this.preventPageScroll;
    }

    setPreventPageScroll(value) {
      const nextValue = Boolean(value);
      if (this.preventPageScroll === nextValue) return;
      this.preventPageScroll = nextValue;
      if (this.interaction && typeof this.interaction.applyHoverVisuals === "function") {
        this.interaction.applyHoverVisuals();
      }
    }

    canScrollFurther(direction = 0) {
      if (!Number.isFinite(direction) || direction === 0) {
        this.setPreventPageScroll(true);
        return true;
      }

      const progress = this.getScrollProgress(this.scroll.target);
      const threshold = clamp(
        typeof CONFIG.scroll.releaseThreshold === "number" ? CONFIG.scroll.releaseThreshold : 0.02,
        0,
        0.3
      );

      let canScroll = true;
      if (direction > 0) canScroll = progress < 1 - threshold;
      else if (direction < 0) canScroll = progress > threshold;

      this.setPreventPageScroll(canScroll);
      return canScroll;
    }

    syncIntroBoundaries() {
      if (!this.introShowcase.active || this.introShowcase.completed) return;

      const introConfig = CONFIG.introShowcase || {};
      const range = this.scroll.lastValue - this.scroll.firstValue;

      const overshootFactor =
        typeof introConfig.startOvershoot === "number" ? clamp(introConfig.startOvershoot, 0, 1) : 0;

      const referenceArtwork = this.rendererController?.artworks?.[0] || null;

      let rightScrollValue = this.scroll.lastValue;
      let leftScrollValue = this.scroll.firstValue;
      let horizontalSign = 1;

      if (referenceArtwork) {
        const projectAt = (scrollValue, verticalValue) => {
          const trackOffset = -scrollValue * this.scroll.scale;
          return this.rendererController.projectedScreenPosition(referenceArtwork, trackOffset, verticalValue);
        };

        const xFirst = projectAt(this.scroll.firstValue, this.vertical.start).x;
        const xLast = projectAt(this.scroll.lastValue, this.vertical.start).x;

        if (Number.isFinite(xFirst) && Number.isFinite(xLast)) {
          if (xFirst > xLast) {
            rightScrollValue = this.scroll.firstValue;
            leftScrollValue = this.scroll.lastValue;
          } else {
            rightScrollValue = this.scroll.lastValue;
            leftScrollValue = this.scroll.firstValue;
          }
        }

        const scrollDelta = Math.abs(range) > 0 ? Math.abs(range) * 0.1 : 0.1;
        const xAt = projectAt(leftScrollValue, this.vertical.start).x;
        const xTest = projectAt(leftScrollValue + scrollDelta, this.vertical.start).x;
        if (Number.isFinite(xAt) && Number.isFinite(xTest)) {
          horizontalSign = xTest > xAt ? 1 : -1;
        }
      }

      const overshoot = Number.isFinite(range) ? Math.abs(range) * overshootFactor * -horizontalSign : 0;

      this.introShowcase.from = leftScrollValue + overshoot;
      this.introShowcase.to = this.scroll.default;

      this.scroll.current = this.introShowcase.from;
      this.scroll.target = this.introShowcase.from;

      this.applyImmediateOffset();
    }

    shouldUseGalleryScroll(clientX, clientY) {
      if (!this.interaction || !this.container) return false;
      if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return false;

      const hasActiveScroll = this.scrollStrategy?.hasActiveMomentum();
      if (hasActiveScroll) return true;

      const rect = this.container.getBoundingClientRect();
      const containerX = clientX - rect.left;
      const containerY = clientY - rect.top;

      const isInsideContainer =
        containerX >= 0 && containerY >= 0 && containerX <= rect.width && containerY <= rect.height;

      if (!isInsideContainer) return false;

      if (this.interaction.hovered) {
        const hoveredBounds = this.interaction.screenBounds.get(this.interaction.hovered);
        if (hoveredBounds) {
          const margin = this.interaction.getActiveMargin(this.interaction.hovered, 2.5);
          if (this.interaction.isPointerInsideBounds(hoveredBounds, margin)) return true;
        }
      }

      if (this.interaction.screenBounds.size === 0) this.interaction.updateScreenBounds(true);

      this.interaction.pointerPx.x = clientX;
      this.interaction.pointerPx.y = clientY;

      const artworkByBounds = this.interaction.pickArtworkByBounds();
      if (artworkByBounds) return true;

      if (typeof this.interaction.isPointerOverArtwork === "function") {
        return this.interaction.isPointerOverArtwork(clientX, clientY);
      }

      return false;
    }

    updateScrollMetrics({ reset = false } = {}) {
      if (!this.rendererController) return;

      const previousRange = this.scroll.max - this.scroll.min;
      const previousProgress = previousRange > 0 ? (this.scroll.current - this.scroll.min) / previousRange : 0;

      this.scroll.scale = CONFIG.scroll.speed * CONFIG.spacing;

      const extents = this.rendererController.computeScrollExtents(this.scroll.scale);
      if (!extents) return;

      this.scroll.min = extents.scrollMin;
      this.scroll.max = extents.scrollMax;
      this.scroll.default = extents.scrollDefault;
      this.scroll.firstValue = extents.firstValue;
      this.scroll.lastValue = extents.lastValue;

      this.vertical.start = extents.verticalStart;
      this.vertical.end = extents.verticalEnd;

      const newRange = this.scroll.max - this.scroll.min;

      if (reset || newRange === 0 || !Number.isFinite(previousProgress)) {
        this.scroll.current = this.scroll.default;
      } else {
        const clampedProgress = clamp(previousProgress, 0, 1);
        this.scroll.current = this.scroll.min + clampedProgress * newRange;
      }

      this.scroll.target = this.scroll.current;
      this.scroll.range = newRange;

      if (this.introShowcase.active && !this.introShowcase.completed) this.syncIntroBoundaries();
    }

    applyImmediateOffset() {
      if (!this.rendererController) return;
      const trackOffset = -this.scroll.current * this.scroll.scale;
      const verticalOffset = this.getVerticalOffsetForProgress();
      this.rendererController.applyImmediateOffset(trackOffset, verticalOffset);
    }

    startIntroShowcase() {
      const config = CONFIG.introShowcase;
      if (!config?.enabled || isTouchDevice()) return;
      if (this.introShowcase.active || this.introShowcase.completed) return;
      if (!Number.isFinite(this.scroll.min) || !Number.isFinite(this.scroll.max)) return;
      if (Math.abs(this.scroll.max - this.scroll.min) < 1e-3) return;

      this.introShowcase.delay =
        typeof config.delay === "number" ? config.delay : this.introShowcase.delay;

      this.introShowcase.duration = Math.max(
        typeof config.duration === "number" ? config.duration : this.introShowcase.duration,
        1000
      );

      this.introShowcase.cancelOnInput = config.cancelOnInput !== false;
      this.introShowcase.startTime = performance.now() + this.introShowcase.delay;
      this.introShowcase.active = true;

      this.syncIntroBoundaries();

      if (this.scrollStrategy?.manual) this.scrollStrategy.manual.velocity = 0;
    }

    cancelIntroShowcase({ markCompleted = true } = {}) {
      if (!this.introShowcase.active && !markCompleted) return;
      this.introShowcase.active = false;
      if (markCompleted) this.introShowcase.completed = true;
    }

    updateIntroShowcase(now) {
      if (!this.introShowcase.active) return;
      if (now < this.introShowcase.startTime) return;

      const elapsed = now - this.introShowcase.startTime;
      const progress = clamp(elapsed / this.introShowcase.duration, 0, 1);
      const eased = easeInOutCubic(progress);

      const nextValue = lerp(this.introShowcase.from, this.introShowcase.to, eased);
      this.scroll.target = nextValue;

      if (progress >= 1) this.cancelIntroShowcase({ markCompleted: true });
    }

    getScrollProgress(value = this.scroll.current) {
      const totalDelta = this.scroll.lastValue - this.scroll.firstValue;
      if (!Number.isFinite(totalDelta) || Math.abs(totalDelta) < 1e-6) return 0;
      const progress = (value - this.scroll.firstValue) / totalDelta;
      return clamp(progress, 0, 1);
    }

    getVerticalOffsetForProgress(progress = this.getScrollProgress()) {
      return lerp(this.vertical.start, this.vertical.end, progress);
    }

    scheduleResize({ immediate = false } = {}) {
      if (immediate || !this.isIosSafari) {
        this.onResize();
        return;
      }
      if (this.resizeDebounceTimeout) clearTimeout(this.resizeDebounceTimeout);

      this.resizeDebounceTimeout = setTimeout(() => {
        this.resizeDebounceTimeout = null;
        this.onResize();
      }, this.resizeDebounceDelay);
    }

    onResize() {
      if (!this.rendererController) return;
      this.rendererController.resize();
      this.updateScrollMetrics();
      this.applyImmediateOffset();
    }

    /* ===========================
       ✅ NEW: STACK DROP INTRO
       =========================== */
    startStackDrop() {
      const cfg = CONFIG.introStackDrop;
      if (!cfg?.enabled || isTouchDevice()) return;
      if (this.stackDrop.completed || this.stackDrop.active) return;

      this.stackDrop.active = true;
      this.stackDrop.completed = false;
      this.stackDrop.startTime = performance.now() + this.stackDrop.delay;
      this.stackDrop.y = this.stackDrop.startYOffset;

      if (this.stackDrop.cancelOnInput) {
        this._cancelStackDrop = () => {
          this.stackDrop.active = false;
          this.stackDrop.completed = true;
          this.stackDrop.y = 0;

          window.removeEventListener("wheel", this._cancelStackDrop, { passive: true });
          window.removeEventListener("touchstart", this._cancelStackDrop, { passive: true });
          window.removeEventListener("mousedown", this._cancelStackDrop, { passive: true });
          this._cancelStackDrop = null;
        };

        window.addEventListener("wheel", this._cancelStackDrop, { passive: true });
        window.addEventListener("touchstart", this._cancelStackDrop, { passive: true });
        window.addEventListener("mousedown", this._cancelStackDrop, { passive: true });
      }
    }

    updateStackDrop(now) {
      if (!this.stackDrop.active) return;
      if (now < this.stackDrop.startTime) return;

      const t = clamp((now - this.stackDrop.startTime) / this.stackDrop.duration, 0, 1);

      const easeOut = 1 - Math.pow(1 - t, 3);
      const overs = this.stackDrop.overshoot;
      const overshootCurve = easeOut + overs * Math.sin(Math.PI * easeOut);

      this.stackDrop.y = lerp(this.stackDrop.startYOffset, 0, clamp(overshootCurve, 0, 1.2));

      if (t >= 1) {
        this.stackDrop.active = false;
        this.stackDrop.completed = true;
        this.stackDrop.y = 0;

        if (this._cancelStackDrop) {
          window.removeEventListener("wheel", this._cancelStackDrop, { passive: true });
          window.removeEventListener("touchstart", this._cancelStackDrop, { passive: true });
          window.removeEventListener("mousedown", this._cancelStackDrop, { passive: true });
          this._cancelStackDrop = null;
        }
      }
    }

    animate() {
      if (this.useManualScroll && this.scrollStrategy) this.scrollStrategy.update();

      this.updateIntroShowcase(performance.now());

      const prevScroll = this.scroll.current;
      this.scroll.current += (this.scroll.target - this.scroll.current) * CONFIG.scroll.lerp;

      const trackOffset = -this.scroll.current * this.scroll.scale;

      const baseVerticalOffset = this.getVerticalOffsetForProgress();
      const scrollDelta = Math.abs(this.scroll.current - prevScroll);

      // ✅ apply stack drop
      this.updateStackDrop(performance.now());
      const verticalOffset = baseVerticalOffset + (this.stackDrop?.y || 0);

      if (this.rendererController) {
        this.rendererController.renderFrame({ trackOffset, verticalOffset, scrollDelta });
      }
    }

    destroy() {
      if (this.rendererController) this.rendererController.stopAnimationLoop();

      if (this.scrollStrategy) {
        this.scrollStrategy.detach();
        this.scrollStrategy = null;
      }

      if (this.resizeDebounceTimeout) {
        clearTimeout(this.resizeDebounceTimeout);
        this.resizeDebounceTimeout = null;
      }

      if (this.resizeObserver) {
        this.resizeObserver.disconnect();
        this.resizeObserver = null;
      } else {
        window.removeEventListener("resize", this.handleResize);
      }

      if (this.rendererController) {
        this.rendererController.destroy();
        this.rendererController = null;
      }

      this.interaction = null;
      this.initialized = false;

      if (this._cancelStackDrop) {
        window.removeEventListener("wheel", this._cancelStackDrop, { passive: true });
        window.removeEventListener("touchstart", this._cancelStackDrop, { passive: true });
        window.removeEventListener("mousedown", this._cancelStackDrop, { passive: true });
        this._cancelStackDrop = null;
      }
    }
  }

  window.initializeGalleryScene = () => {
    if (!window.__galleryScene) window.__galleryScene = new SceneApp();
    window.__galleryScene.init();
  };

  function initGallery() {
    if (typeof THREE !== "undefined") {
      window.initializeGalleryScene();
    } else {
      const checkThree = setInterval(() => {
        if (typeof THREE !== "undefined") {
          clearInterval(checkThree);
          window.initializeGalleryScene();
        }
      }, 100);

      setTimeout(() => clearInterval(checkThree), 10000);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initGallery);
  } else {
    setTimeout(initGallery, 100);
  }
})();