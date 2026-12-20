// ==================== Site Modal ====================

// Soft, non-blocking feedback on the free-text UTM coordinates field — reuses
// the same parser the Map tab uses to plot sites, so admins can tell up front
// whether what they typed will actually place a pin.
function checkSiteCoordinatesFormat() {
  const hint = document.getElementById("siteCoordinatesHint");
  if (!hint) return;
  const value = (document.getElementById("siteCoordinates")?.value || "").trim();
  if (!value) {
    hint.style.display = "none";
    return;
  }
  const parsed = window.parseUtmCoordinates ? parseUtmCoordinates(value) : null;
  hint.style.display = "block";
  if (parsed) {
    hint.style.color = "var(--success-color)";
    hint.innerHTML = `<i class="fa-solid fa-circle-check" style="margin-right: 0.3rem"></i>${escapeHTML(t("site.utmHint.valid"))}`;
  } else {
    hint.style.color = "var(--warning-color)";
    hint.innerHTML = `<i class="fa-solid fa-triangle-exclamation" style="margin-right: 0.3rem"></i>${escapeHTML(t("site.utmHint.invalid"))}`;
  }
}

function openSiteModal(siteId) {
  const site = window.appState.sites.find((s) => s.id === siteId);
  document.getElementById("siteId").value = site.id;
  document.getElementById("siteIdDisplay").value = site.id;
  document.getElementById("sectorId").value = site.sector_id;
  document.getElementById("siteName").value = site.name;
  document.getElementById("siteCoordinates").value = site.coordinates_utm;
  document.getElementById("siteType").value = site.site_type;
  document.getElementById("siteModalTitle").textContent = t("site.editTitle");
  document.getElementById("deleteSiteBtn").style.display = "block";
  checkSiteCoordinatesFormat();
  openModal("siteModal");
}

function closeSiteModal() {
  closeModal("siteModal");
}

async function saveSite() {
  const siteId = document.getElementById("siteId").value;
  const sectorId = document.getElementById("sectorId").value;
  const siteName = document.getElementById("siteName").value.trim();

  if (!siteName) {
    showNotification(t("error.fillRequired"), "error");
    return;
  }

  // Check for duplicate name (excluding current site when editing)
  const duplicate = window.appState.sites.find(
    (s) => s.name.toLowerCase() === siteName.toLowerCase() && s.id !== siteId,
  );
  if (duplicate) {
    showNotification(t("error.siteNameExists"), "error");
    return;
  }

  const siteData = {
    name: siteName,
    coordinates_utm: document.getElementById("siteCoordinates").value,
    site_type: document.getElementById("siteType").value,
  };

  await withSaveSpinner("siteModal", async () => {
    if (siteId) {
      await apiCall(`/sites/${siteId}`, "POST", siteData);
    } else {
      await apiCall("/sites", "POST", { ...siteData, sector_id: sectorId });
    }
    showNotification(t("notify.siteSaved"), "success");
    markModalClean("siteModal");
    closeSiteModal();
    await loadAllData();
    renderOverview();
    if (window.renderMapTab && document.getElementById("map")?.classList.contains("active"))
      renderMapTab();
  }).catch(() => showNotification(t("notify.siteSaveFailed"), "error"));
}

async function deleteSite() {
  const siteId = document.getElementById("siteId").value;
  if (!confirm(t("confirm.deleteSite"))) return;

  try {
    await apiCall(`/sites/${siteId}`, "DELETE");
    showNotification(t("notify.siteDeleted"), "success");
    closeSiteModal();
    await loadAllData();
    populateSelects();
    renderOverview();
    if (window.renderMapTab && document.getElementById("map")?.classList.contains("active"))
      renderMapTab();
  } catch (error) {
    showNotification(t("notify.siteDeleteFailed"), "error");
  }
}

function openAddSiteModalForSector(sectorId) {
  document.getElementById("sectorId").value = sectorId;
  document.getElementById("siteId").value = "";
  document.getElementById("siteIdDisplay").value = "";
  document.getElementById("siteName").value = "";
  document.getElementById("siteCoordinates").value = "";
  document.getElementById("siteType").value = "Fixed";
  document.getElementById("siteModalTitle").textContent = t("site.addTitle");
  document.getElementById("deleteSiteBtn").style.display = "none";
  checkSiteCoordinatesFormat();
  openModal("siteModal");
}

// Export for inline onclick handlers
window.openSiteModal = openSiteModal;
window.closeSiteModal = closeSiteModal;
window.saveSite = saveSite;
window.deleteSite = deleteSite;
window.openAddSiteModalForSector = openAddSiteModalForSector;
window.checkSiteCoordinatesFormat = checkSiteCoordinatesFormat;
