"use strict";

/* Road Discovery AU · Quartz Outback Time Studios · pitched driving camera */
(() => {
  function installDriveView() {
    const map = state.map;
    const shell = document.getElementById("appShell");
    const locate = document.getElementById("locateBtn");
    const north = document.getElementById("mapNorthIndicator");
    if (!map || !shell || !north || !locate || document.getElementById("rdDriveView")) return;

    const phone = matchMedia("(max-width: 759px), (pointer: coarse) and (max-height: 600px)");
    const plane = map.getContainer();
    const lens = document.createElement("div");
    lens.id = "rdDriveLens";
    const style = document.createElement("style");
    style.textContent = `
      #rdDriveView {
        position: absolute; z-index: 1070; font-size: 15px; font-weight: 800;
        min-width: 44px; min-height: 44px;
      }
      #rdDriveView[hidden], #rdBrowseMap[hidden] { display: none; }
      #rdDriveView[aria-pressed="true"] { color: #ffb04a; border-color: #ff8a18; }
      #rdDriveLens { display: contents; }
      #rdDriveLens.rd-pitched {
        display: block; position: absolute; z-index: 1; overflow: hidden;
        left: calc(50% - var(--rd-lens-half)); top: calc(65% - var(--rd-horizon-depth));
        transform-origin: 50% var(--rd-horizon-depth);
        transform: perspective(var(--rd-distance)) rotateX(40deg) scale(var(--rd-scale));
        pointer-events: none;
      }
      #rdDriveLens.rd-pitched #map {
        position: absolute; inset: auto; transform-origin: center;
        left: calc(50% - var(--rd-map-half)); top: calc(var(--rd-horizon-depth) - var(--rd-map-half));
        width: var(--rd-side); height: var(--rd-side);
        transition: transform 160ms linear;
      }
      #rdDriveLens.rd-pitched .road-user-combined { transform: scale(var(--rd-marker-scale)); }
      #rdDriveLens.rd-pitched .road-user-combined-heading { transition: none; }
      #mapNorthIndicator.rd-pitched-north .map-north-arrow {
        transform: rotate(var(--rd-camera-bearing, 0deg)) !important; transition: none;
      }
      #rdBrowseMap {
        position: absolute; inset: 0; z-index: 2; background: transparent;
        width: 100%; height: 100%; padding: 0; border: 0; touch-action: manipulation;
      }
    `;
    document.head.append(style);
    plane.before(lens);
    lens.append(plane);

    const button = document.createElement("button");
    button.id = "rdDriveView";
    button.type = "button";
    button.className = "tool-btn";
    const browse = document.createElement("button");
    browse.id = "rdBrowseMap";
    browse.type = "button";
    browse.hidden = true;
    browse.setAttribute("aria-label", "Return to 2D to explore the map");
    shell.append(browse, button);

    let pitched = false;
    let trackingFollow = false;
    let flatZoom = 0;
    let originalTransform = "";
    let targetBearing = 0;
    let paintedBearing = null;
    let headingFrame = 0;
    let lastWidth = 0;
    let lastHeight = 0;
    let gpsWatch = null;
    let followFrame = 0;
    let followPoint = null;
    let lastFollowPoint = null;
    const savedPadding = new Map();

    // Sensor headings change the camera angle. GPS fixes move its centre.
    const originalUpdateMarker = updateUserMarker;
    updateUserMarker = function (point) {
      const result = originalUpdateMarker(point);
      if ((pitched || state.followUser) && Number.isFinite(point?.lat) && Number.isFinite(point?.lng)) {
        if (pitched) state.followUser = true;
        if (!lastFollowPoint || point.lat !== lastFollowPoint.lat || point.lng !== lastFollowPoint.lng) {
          followPoint = {lat: point.lat, lng: point.lng};
          if (!followFrame && !document.hidden) followFrame = requestAnimationFrame(followPosition);
        }
      }
      return result;
    };

    function followPosition() {
      followFrame = 0;
      if ((!pitched && !state.followUser) || document.hidden || !followPoint) return;
      lastFollowPoint = followPoint;
      map.panTo([followPoint.lat, followPoint.lng], {animate: false});
    }

    function syncGpsWatch() {
      const appWatching = state.watchId != null || state.multiplayer?.watchId != null;
      const needsWatch = trackingFollow && state.followUser && !document.hidden && !appWatching && navigator.geolocation;
      if (!needsWatch && gpsWatch !== null) {
        navigator.geolocation.clearWatch(gpsWatch);
        gpsWatch = null;
      }
      if (!needsWatch || gpsWatch !== null) return;
      gpsWatch = navigator.geolocation.watchPosition((position) => {
        if (!trackingFollow || !state.followUser || document.hidden || state.watchId != null || state.multiplayer?.watchId != null) return;
        const point = positionToPoint(position);
        if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return;
        state.currentPoint = point;
        updateUserMarker(point);
      }, (error) => {
        if (!trackingFollow || !state.followUser || document.hidden) return;
        if (error.code === 1) {
          showToast("Allow location access to follow your position");
        } else {
          showToast("Waiting for GPS to follow your position");
        }
      }, {enableHighAccuracy: true, maximumAge: 1000, timeout: 10000});
    }

    // Drive and multiplayer watches take over GPS when they start. Defer this
    // check until nested start/stop calls have completed their state changes.
    function watchTransition(original) {
      return function (...args) {
        try {
          return original.apply(this, args);
        } finally {
          queueMicrotask(syncGpsWatch);
        }
      };
    }
    beginGpsWatch = watchTransition(beginGpsWatch);
    stopGpsWatch = watchTransition(stopGpsWatch);
    startMultiplayerLocationWatch = watchTransition(startMultiplayerLocationWatch);
    stopMultiplayerLocationWatch = watchTransition(stopMultiplayerLocationWatch);
    const originalLocate = locateUser;
    locateUser = async function (...args) {
      const result = await originalLocate.apply(this, args);
      trackingFollow = Boolean(state.followUser);
      syncGpsWatch();
      return result;
    };
    map.on("dragstart", () => {
      state.followUser = false;
      cancelAnimationFrame(followFrame);
      followFrame = 0;
      followPoint = lastFollowPoint = null;
      syncGpsWatch();
    });
    // Reuse the app's compass/GPS heading even during a parked preview.
    const navigationActive = hs47NavigationIsActive;
    hs47NavigationIsActive = () => pitched || (trackingFollow && state.followUser) || navigationActive();

    // A sensor turn rotates the already-drawn map. Leave Leaflet's projection
    // north-up for the whole 3D session, including its GPS and waypoint layers.
    const flatSetBearing = hs47SetMapBearing;
    hs47SetMapBearing = function (target, ...rest) {
      if (map.rdSmoothZooming) return;
      if (!pitched) return flatSetBearing(target, ...rest);
      if (!Number.isFinite(target)) return;
      targetBearing = ((target % 360) + 360) % 360;
      if (!headingFrame && !document.hidden) headingFrame = requestAnimationFrame(paintBearing);
    };

    function paintBearing() {
      headingFrame = 0;
      if (!pitched || document.hidden) return;
      if (paintedBearing !== null &&
          Math.abs(hs47ShortestBearingTurn(paintedBearing, targetBearing)) < 0.75) return;
      paintedBearing = paintedBearing === null ? targetBearing :
        paintedBearing + hs47ShortestBearingTurn(paintedBearing, targetBearing);
      plane.style.transform = "rotate(" + paintedBearing + "deg)";
      north.style.setProperty("--rd-camera-bearing", paintedBearing + "deg");
    }

    // A route may finish loading after the rider already chose 3D follow.
    // Keep the route chooser and selected lines, with the camera on the rider.
    const commitRoute = rd120CommitNormalRoute;
    rd120CommitNormalRoute = function (route, start, options) {
      return commitRoute(route, start, pitched && options?.fit ? {...options, fit: false} : options);
    };
    const fitChoices = rd120FitRouteChoices;
    rd120FitRouteChoices = function () {
      if (pitched && state.rd120RouteChoice.context === "normal") return;
      return fitChoices();
    };

    function updateButton() {
      button.hidden = !phone.matches;
      const label = pitched ? "2D" : "3D";
      if (button.textContent !== label) button.textContent = label;
      button.setAttribute("aria-label", "3D driving view");
      button.setAttribute("aria-pressed", String(pitched));
      button.title = pitched ? "Return to 2D" : "Look ahead in 3D";
      const base = shell.getBoundingClientRect();
      const anchor = locate.getBoundingClientRect();
      button.style.left = (anchor.right - base.left + 8) + "px";
      button.style.bottom = (base.bottom - anchor.bottom) + "px";
      button.style.height = anchor.height + "px";
    }

    function sizeCamera() {
      const width = shell.clientWidth;
      const height = shell.clientHeight;
      if (!width || !height || (width === lastWidth && height === lastHeight)) return;
      lastWidth = width;
      lastHeight = height;

      // Invert the perspective at the screen edges. Only this rectangle needs
      // compositing; far corners fit inside the square map at every bearing.
      const pitch = 40 * Math.PI / 180;
      const distance = 2.4 * height;
      const forward = 0.65 * height;
      const behind = height - forward;
      const farY = forward / (Math.cos(pitch) - forward * Math.sin(pitch) / distance);
      const nearY = behind / (Math.cos(pitch) + behind * Math.sin(pitch) / distance);
      const farX = width / 2 * (1 + farY * Math.sin(pitch) / distance);
      const side = Math.max(8, Math.floor(Math.min(704, Math.sqrt(width * height * 1.25))));
      const scale = 2 * Math.hypot(farX, farY) / (side - 4);
      const halfWidth = Math.ceil(farX / scale) + 1;
      const horizonDepth = Math.ceil(farY / scale) + 1;
      const css = lens.style;
      css.width = 2 * halfWidth + "px";
      css.height = horizonDepth + Math.ceil(nearY / scale) + 1 + "px";
      css.setProperty("--rd-side", side + "px");
      css.setProperty("--rd-map-half", side / 2 + "px");
      css.setProperty("--rd-lens-half", halfWidth + "px");
      css.setProperty("--rd-horizon-depth", horizonDepth + "px");
      css.setProperty("--rd-distance", distance + "px");
      css.setProperty("--rd-scale", String(scale));
      css.setProperty("--rd-marker-scale", String(1.3 / scale));
    }

    function setPitch(enabled, northUp = false) {
      if (enabled === pitched) return;
      const current = state.currentPoint;
      const hasPosition = current && Number.isFinite(current.lat) && Number.isFinite(current.lng);
      map.stop();
      const centre = enabled && hasPosition ? [current.lat, current.lng] : map.getCenter();
      let zoom;
      if (enabled) {
        trackingFollow = true;
        state.followUser = true;
        flatZoom = map.getZoom();
        zoom = Math.max(map.getMinZoom(), (hasPosition ? Math.max(16, flatZoom) : flatZoom) - 1);
        originalTransform = plane.style.transform;
        targetBearing = hs47MapBearing();
        if (targetBearing) map.setBearing?.(0);
        paintedBearing = null;
        lastWidth = lastHeight = 0;
        sizeCamera();
        for (const renderer of [state.navigationSvgRenderer, state.userAccuracySvgRenderer,
                                state.userLocationSvgRenderer]) {
          if (!renderer || savedPadding.has(renderer)) continue;
          savedPadding.set(renderer, renderer.options.padding);
          renderer.options.padding = Math.min(renderer.options.padding, 0.1);
        }
      } else {
        zoom = flatZoom;
        cancelAnimationFrame(followFrame);
        followFrame = 0;
        followPoint = lastFollowPoint = null;
        cancelAnimationFrame(headingFrame);
        headingFrame = 0;
        plane.style.transform = originalTransform;
        for (const [renderer, padding] of savedPadding) renderer.options.padding = padding;
        savedPadding.clear();
      }
      pitched = enabled;
      syncGpsWatch();
      lens.classList.toggle("rd-pitched", enabled);
      north.classList.toggle("rd-pitched-north", enabled);
      browse.hidden = !enabled;
      map.invalidateSize({animate: false, pan: false});
      map.setView(centre, zoom, {animate: false, reset: true});
      if (enabled) {
        paintBearing();
        state.followUser = true;
        state.mapHeadingMode = "heading";
        if (state.customConquest) state.customConquest.followBotId = null;
        void hs48RequestCompassPermission();
        if (hasPosition) hs47ApplyHeadingView(current);
        hs48ApplySelectedHeading();
        if (!hasPosition) void locateUser({zoom: false, quiet: true});
      } else {
        flatSetBearing(northUp ? 0 : targetBearing);
      }
      hs48RefreshCompassListener();
      hs47UpdateNorthIndicator();
      updateButton();
    }

    function onLayout() {
      if (!phone.matches) setPitch(false);
      if (pitched && (lastWidth !== shell.clientWidth || lastHeight !== shell.clientHeight)) {
        sizeCamera();
        map.invalidateSize({animate: false});
      }
      updateButton();
    }

    button.addEventListener("click", () => setPitch(!pitched));
    // Leaflet expects a flat hit plane for dragging and selecting waypoints.
    // A tap on the driving view returns the rider to the interactive 2D map.
    browse.addEventListener("click", () => {
      state.followUser = false;
      setPitch(false);
    });
    north.addEventListener("click", () => setPitch(false, true), true);
    document.getElementById("setWaypointBtn")?.addEventListener("click", () => {
      state.followUser = false;
      setPitch(false);
      syncGpsWatch();
    }, true);
    if (window.ResizeObserver) {
      const observer = new ResizeObserver(onLayout);
      observer.observe(shell);
      observer.observe(locate);
    }
    window.addEventListener("resize", onLayout);
    phone.addEventListener("change", onLayout);
    document.addEventListener("visibilitychange", () => {
      syncGpsWatch();
      if (document.hidden) {
        cancelAnimationFrame(followFrame);
        followFrame = 0;
        cancelAnimationFrame(headingFrame);
        headingFrame = 0;
      } else if (pitched || state.followUser) {
        const point = state.currentPoint;
        if (Number.isFinite(point?.lat) && Number.isFinite(point?.lng)) {
          followPoint = {lat: point.lat, lng: point.lng};
          if (!followFrame) followFrame = requestAnimationFrame(followPosition);
        }
        hs48ApplySelectedHeading();
        if (!headingFrame) headingFrame = requestAnimationFrame(paintBearing);
      }
    });
    onLayout();
  }
  document.addEventListener("DOMContentLoaded", installDriveView, {once: true});
})();

/* Personal location marker, shared by the flat map and the driving view. */
document.addEventListener("DOMContentLoaded", function installIndicatorColours() {
  const anchor = document.getElementById("locationMarkerForcedNote");
  if (!anchor || document.getElementById("rdIndicatorColourSetting")) return;

  const storageKey = "roadDiscoveryAU.indicatorColour.v1";
  const saved = readJson(storageKey, null);
  const valid = typeof saved?.colour === "string" && rd71ValidTrailColourKey(saved.colour);
  let enabled = valid && saved.enabled === true;
  let key = valid ? saved.colour : "lime";
  let tint;
  let halo;

  // The existing app assigns marker colours to players, teams and spectators.
  // Outside those modes the same hooks style our position dot and heading arrow.
  const originalColour = hs50OwnMarkerColour;
  const originalHalo = hs50OwnMarkerHaloColour;
  function usePersonalColour() {
    return enabled && !hasActiveHideSeekRound() && !hasActiveConquestRound() &&
      !rd89IsRallyPhase() && !(state.conquest.viewerIsSpectator && rd87IsCustomConquest());
  }
  hs50OwnMarkerColour = () => usePersonalColour() ? tint : originalColour();
  hs50OwnMarkerHaloColour = () => usePersonalColour() ? halo : originalHalo();

  const style = document.createElement("style");
  style.textContent = `
    #rdIndicatorColourSetting { margin: 10px 0; }
    #rdIndicatorColourGrid { margin-top: 8px; }
    #rdIndicatorColourGrid[hidden] { display: none; }
    #rdIndicatorColourGrid .selected::after { content: "✓"; margin-left: auto; font-weight: 800; }
    #rdIndicatorColourToggle:focus-visible + .toggle-switch { outline: 2px solid currentColor; outline-offset: 3px; }
    #map.rd-indicator-colour .road-user-combined-arrow {
      filter: drop-shadow(0 0 1px #eef7ff) drop-shadow(0 0 5px var(--road-marker-halo));
    }
    #map.rd-indicator-colour .road-user-combined-dot {
      box-shadow: 0 0 0 2px rgba(5,7,10,.25), 0 0 10px var(--road-marker-halo);
    }
  `;
  document.head.append(style);

  const setting = document.createElement("div");
  setting.id = "rdIndicatorColourSetting";
  setting.innerHTML = `
    <label class="toggle-row" for="rdIndicatorColourToggle">
      <span class="toggle-text">
        <strong id="rdIndicatorColourLabel">Indicator colour</strong>
        <span id="rdIndicatorColourValue"></span>
      </span>
      <input id="rdIndicatorColourToggle" class="toggle-input" type="checkbox"
        aria-labelledby="rdIndicatorColourLabel" aria-describedby="rdIndicatorColourValue"
        aria-controls="rdIndicatorColourGrid">
      <span class="toggle-switch" aria-hidden="true"><span class="toggle-knob"></span></span>
    </label>
    <div id="rdIndicatorColourGrid" class="trail-colour-grid" role="group" aria-label="Choose indicator colour" hidden></div>
  `;
  anchor.after(setting);
  const help = document.createElement("details");
  help.style.cssText="margin:12px 0;padding:10px;border-radius:10px;background:#1b2025;border:1px solid #66503b";
  const summary=document.createElement("summary");
  summary.textContent="How Offline Record works";
  const description=document.createElement("p");
  description.textContent=RD_OFFLINE_HELP;
  help.append(summary,description);setting.after(help);
  const toggle = document.getElementById("rdIndicatorColourToggle");
  const label = document.getElementById("rdIndicatorColourValue");
  const grid = document.getElementById("rdIndicatorColourGrid");
  for (const [value, colour] of Object.entries(RD71_TRAIL_COLOURS)) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "trail-colour-choice";
    button.dataset.indicatorColour = value;
    button.style.setProperty("--trail-choice-colour", colour.trail);
    button.innerHTML = '<span class="trail-colour-swatch" aria-hidden="true"></span>' +
      '<span class="trail-colour-label"></span>';
    button.lastElementChild.textContent = colour.label;
    grid.append(button);
  }

  function update() {
    const colour = RD71_TRAIL_COLOURS[key];
    tint = colour.trail;
    halo = tint + "3d"; // 24% opacity, matching the standard marker halo.
    toggle.checked = enabled;
    grid.hidden = !enabled;
    label.textContent = enabled ? colour.label : "Default blue";
    for (const button of grid.children) {
      const selected = button.dataset.indicatorColour === key;
      button.classList.toggle("selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    }
    document.getElementById("map")?.classList.toggle("rd-indicator-colour", enabled);
    applyHideSeekOwnMarkerStyle();
  }

  function save() {
    writeJson(storageKey, {enabled, colour: key});
    update();
  }

  toggle.addEventListener("change", () => {
    enabled = toggle.checked;
    save();
  });
  grid.addEventListener("click", (event) => {
    const value = event.target.closest("button[data-indicator-colour]")?.dataset.indicatorColour;
    if (!enabled || !rd71ValidTrailColourKey(value) || value === key) return;
    key = value;
    save();
  });
  update();
}, {once: true});

document.addEventListener("DOMContentLoaded", function installSmoothFollow() {
  const map = state.map;
  if (!map || map.rdSmoothFollow) return;
  map.rdSmoothFollow = true;
  const originalPan = map.panTo.bind(map);
  const nativePan = state.hs50OriginalPanTo || originalPan;
  const originalDraw = hs47DrawHeadingMarker;
  let target = null;
  let lastFixAt = 0;
  let duration = 800;
  let markerFrame = 0;
  let panTarget = null;
  let panZoom = null;
  map.rdSmoothZooming = false;

  function following() {
    return state.followUser && hs47NavigationIsActive() && !document.hidden;
  }

  function cancelMotion() {
    cancelAnimationFrame(markerFrame);
    markerFrame = 0;
    panTarget = null;
    if (!map.rdSmoothZooming) map.stop();
  }

  map.panTo = function (point, options = {}) {
    if (map.rdSmoothZooming) return map;
    if (!following()) return originalPan(point, options);
    const next = L.latLng(point);
    const zoom = map.getZoom();
    if (panTarget && panZoom === zoom && panTarget.equals(next)) return map;
    panTarget = next;
    panZoom = zoom;
    const distance = map.getCenter().distanceTo(next);
    const fresh = performance.now() - lastFixAt < 3000;
    return nativePan(next, {
      ...options,
      animate: fresh && distance < 150,
      duration: duration / 1000,
      easeLinearity: 1
    });
  };

  hs47DrawHeadingMarker = function (point) {
    if (!Number.isFinite(point?.lat) || !Number.isFinite(point?.lng)) return originalDraw(point);
    const next = L.latLng(point.lat, point.lng);
    if (!following()) {
      cancelAnimationFrame(markerFrame);
      markerFrame = 0;
      target = next;
      lastFixAt = 0;
      return originalDraw(point);
    }
    if (target?.equals(next) && state.userHeadingMarker) {
      hs47StyleHeadingMarker();
      return;
    }
    const now = performance.now();
    const elapsed = lastFixAt ? now - lastFixAt : Infinity;
    duration = Math.min(1000, Math.max(250, elapsed * 0.9));
    lastFixAt = now;
    target = next;
    const marker = state.userHeadingMarker;
    const from = marker?.getLatLng();
    cancelAnimationFrame(markerFrame);
    markerFrame = 0;
    if (!marker || !from || elapsed > 3000 || from.distanceTo(next) > 150 ||
        Number(point.accuracy) > MAX_GPS_ACCURACY_M) {
      return originalDraw(point);
    }
    hs47StyleHeadingMarker();
    function step(time) {
      markerFrame = 0;
      if (!following() || state.userHeadingMarker !== marker) return;
      const progress = Math.min(1, Math.max(0, (time - now) / duration));
      marker.setLatLng([
        from.lat + (next.lat - from.lat) * progress,
        from.lng + (next.lng - from.lng) * progress
      ]);
      if (progress < 1) markerFrame = requestAnimationFrame(step);
    }
    markerFrame = requestAnimationFrame(step);
  };

  map.on("dragstart", cancelMotion);
  map.on("zoomstart", () => {
    // Leaflet owns its centre, transforms and tile levels throughout a zoom.
    // Calling stop() here can re-enter setZoom() at an intermediate level.
    map.rdSmoothZooming = true;
    cancelMotion();
  });
  map.on("zoomend", () => {
    map.rdSmoothZooming = false;
    panTarget = null;
  });
  document.addEventListener("visibilitychange", cancelMotion);
  for (const id of ["rdDriveView", "rdBrowseMap", "mapNorthIndicator", "setWaypointBtn"]) {
    document.getElementById(id)?.addEventListener("click", cancelMotion, true);
  }
  const finish = finishDrive;
  finishDrive = function (...args) {
    cancelMotion();
    return finish.apply(this, args);
  };
  setInterval(() => {
    if (lastFixAt && performance.now() - lastFixAt > 3000) {
      cancelMotion();
      lastFixAt = 0;
      target = null;
    }
  }, 1000);
}, {once: true});

"use strict";

document.addEventListener("DOMContentLoaded", function installUpdateNotes() {
  // Increase this number and edit the list for each public release.
  const release = 2026112904;
  const metadataKey = "road_discovery_update_seen";
  const prefix = "roadDiscoveryAU.updateSeen.v1/";
  const acknowledged = new Map();
  const syncing = new Set();
  let displayedUser = "";
  let timer;

  const dialog = document.createElement("dialog");
  dialog.id = "rdUpdateNotes";
  dialog.setAttribute("aria-labelledby", "rdUpdateTitle");
  dialog.setAttribute("aria-describedby", "rdUpdateList");
  dialog.innerHTML = `
    <h2 id="rdUpdateTitle">What’s new</h2>
    <ul id="rdUpdateList">
      <li>A simpler road-server warning and an explanation when you choose Offline Record.</li>
      <li>Offline GPS trails stay on this device as a dashed red line after you reopen the map.</li>
      <li>Finish Drive shows how many GPS points were saved. View saved trail takes you back to them.</li>
      <li>Road matching and account backup retry when data becomes available.</li>
      <li>Offline trails match automatically while the app is open online. The ⓘ explains recovery in a bordered box.</li>
      <li>Matching continues to other saved blocks after an uncertain section and shows why points remain pending.</li>
      <li>Recent road downloads can be reused on this device. Tap ⓘ beside Offline Record for help.</li>
    </ul>
    <button id="rdUpdateContinue" type="button" autofocus>Continue</button>
  `;
  const style = document.createElement("style");
  style.textContent = `
    #rdUpdateNotes {
      box-sizing: border-box; width: min(92vw, 450px);
      max-height: calc(100dvh - 40px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
      overflow-y: auto; border: 1px solid #394047; border-radius: 22px;
      padding: 24px; background: #101419; color: #f4f6f8;
      box-shadow: 0 20px 70px #0009; font-family: inherit;
    }
    #rdUpdateNotes::backdrop { background: #000b; }
    #rdUpdateNotes h2 { margin: 0 0 18px; font-size: 26px; }
    #rdUpdateNotes ul { padding-left: 21px; margin: 0 0 23px; }
    #rdUpdateNotes li { margin: 10px 0; line-height: 1.45; color: #d9dfe5; }
    #rdUpdateContinue {
      width: 100%; min-height: 48px; border: 0; border-radius: 13px;
      background: #ff8a18; color: #171008; font-family: inherit; font-size: 17px; font-weight: 800;
      cursor: pointer;
    }
    #rdUpdateContinue:focus-visible { outline: 3px solid white; outline-offset: 4px; }
  `;
  document.head.append(style);
  document.body.append(dialog);

  const localKey = id => prefix + encodeURIComponent(id);
  function localVersion(id) {
    try { return Number(localStorage.getItem(localKey(id))) || 0; }
    catch { return 0; }
  }
  function cloudVersion() {
    return Number(state.auth.user?.user_metadata?.[metadataKey]) || 0;
  }
  function seen(id) {
    return Math.max(localVersion(id), acknowledged.get(id) || 0, cloudVersion()) >= release;
  }
  async function sync(id) {
    if (state.auth.user?.id !== id || !navigator.onLine || syncing.has(id) ||
        cloudVersion() >= release || Math.max(localVersion(id), acknowledged.get(id) || 0) < release) return;
    syncing.add(id);
    try {
      const {data, error} = await state.auth.client.auth.updateUser({
        data: {[metadataKey]: release}
      });
      if (!error && data?.user?.id === id && state.auth.user?.id === id) {
        state.auth.user = data.user;
      }
    } catch {
      // The device acknowledgement is retried when the connection returns.
    } finally {
      syncing.delete(id);
    }
  }
  function check() {
    timer = undefined;
    const auth = state.auth;
    const id = auth.user?.id || "";
    const ready = id && auth.session && auth.profile && !auth.checkingSession && !auth.passwordRecovery;
    if (dialog.open && (!ready || id !== displayedUser)) dialog.close();
    if (!ready) return;
    if (seen(id)) {
      if (dialog.open) dialog.close();
      void sync(id);
      return;
    }
    const playing = state.isRecording || hasActiveHideSeekRound() || hasActiveConquestRound();
    if (document.hidden || playing || state.drivePreparationOverlayActive) return;
    if (!dialog.open) {
      displayedUser = id;
      dialog.showModal();
    }
  }
  function schedule() {
    if (timer === undefined) timer = setTimeout(check, 0);
  }
  dialog.addEventListener("cancel", event => event.preventDefault());
  dialog.querySelector("button").addEventListener("click", () => {
    const id = state.auth.user?.id;
    if (!id || id !== displayedUser) { dialog.close(); schedule(); return; }
    acknowledged.set(id, release);
    try { localStorage.setItem(localKey(id), String(release)); } catch {}
    dialog.close();
    void sync(id);
  });
  const render = renderAuthState;
  renderAuthState = function (...args) {
    const result = render.apply(this, args);
    // Auth requests run after Supabase's auth-state callback has returned.
    schedule();
    return result;
  };
  const finish = finishDrive;
  finishDrive = function (...args) {
    const result = finish.apply(this, args);
    schedule();
    return result;
  };
  window.addEventListener("online", schedule);
  window.addEventListener("storage", event => {
    if (!event.key || event.key.startsWith(prefix)) schedule();
  });
  document.addEventListener("visibilitychange", schedule);
  schedule();
}, {once: true});
