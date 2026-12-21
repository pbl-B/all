import { mountAdminMatching } from "./admin-matching.js";
import { getMissingReports } from "./data/missingReports.js";
import { mountAdminMissingList } from "./admin-missing-list.js";
import { getDashboardCounts } from "./data/dashboard.js";
import { mountAdminDashboard } from "./admin-dashboard.js";
import { getLostItems, getLostItemById, updateLostItem, deleteLostItem } from "./data/lostItems.js";
import { mountAdminItemsList } from "./admin-items-list.js";
import { getCurrentUser, getUserProfile } from "./data/auth.js";
import { supabaseClient } from "./data/supabaseClient.js";
import { createAdminAccess } from "./admin-access.js";

const root = document.getElementById("admin-content");
const template = document.getElementById("admin-template");
const status = document.getElementById("admin-auth-status");

let disposeDashboard = () => {};

const access = createAdminAccess({
    getCurrentUser,
    getUserProfile,
    deny(message) {
        disposeDashboard();
        disposeDashboard = () => {};
        root.hidden = true;
        root.replaceChildren();
        status.hidden = false;
        status.textContent = message;
    },
    allow() {
        root.replaceChildren(template.content.cloneNode(true));
        // Template scripts are inert. Initialize the original UI only after authorization.
        // A function scope permits safe reinitialization after an account switch.
        for (const original of root.querySelectorAll("script")) {
            const script = document.createElement("script");
            script.textContent = `(function () {\n${original.textContent}\n})();`;
            original.replaceWith(script);
        }
        status.hidden = true;
        root.hidden = false;
        disposeDashboard = root.dataset && root.dataset.adminPage === "items"
            ? mountAdminItemsList(root, getLostItems, getLostItemById, updateLostItem, deleteLostItem)
            : root.dataset && root.dataset.adminPage === "missing"
                ? mountAdminMissingList(root, getMissingReports)
                : root.dataset && root.dataset.adminPage === "matching"
                    ? mountAdminMatching(root, {
                        getLostItems, getMissingReports,
                        invoke: (name, options) => supabaseClient.functions.invoke(name, options)
                    })
                    : mountAdminDashboard(root, getDashboardCounts);
    }
});

let pending;
function recheck() {
    // Do not await Supabase auth methods from inside its auth-state callback.
    access.invalidate();
    clearTimeout(pending);
    pending = setTimeout(() => { void access.check(); }, 0);
}
supabaseClient.auth.onAuthStateChange(recheck);
window.addEventListener("pagehide", () => {
    clearTimeout(pending);
    access.invalidate();
});
window.addEventListener("pageshow", recheck);
document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
        clearTimeout(pending);
        access.invalidate();
    } else recheck();
});
recheck();