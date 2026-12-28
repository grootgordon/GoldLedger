package org.goldledger.nativeapp;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.Map;

/** View-free and process-local so a rotation keeps drafts without putting sensitive data in a Bundle. */
final class Page {
    enum Route {
        BOOT, LOGIN, HOME, JOURNAL, FILTER, REPORT, CARDS, CARD, ME, CHOOSE, FORM, REVIEW, REBASE,
        DETAIL, RESULT, PENDING, DEVICES, INVITE, CODE, PASSWORD, PHOTO, WORK, WORK_ITEM, DECLINE
    }

    final Route route;
    final Map<String, String> inputs = new HashMap<>();
    int slot = -1, revision = -1;
    int listIndex, listAnchor = -1, scroll, selection = -1, selectionEnd = -1;
    String focused = "";
    String message = "", errorField = "";
    boolean warning, resetPosition, keepKeyboard;
    Draft draft;
    Draft.Review review;
    Journal journal;
    JSONObject row;
    JSONArray devices;
    Photos.File photo;
    String asset;
    boolean verifyPhoto;

    Page(Route route) {
        this.route = route;
        if (route == Route.JOURNAL) journal = new Journal();
    }

    Page with(String key, Object value) {
        inputs.put(key, String.valueOf(value));
        return this;
    }

    Page with(Draft value) {
        draft = value;
        return this;
    }

    Page withSlot(int value) {
        slot = value;
        return this;
    }

    String get(String key) { return inputs.getOrDefault(key, ""); }
    boolean yes(String key) { return "true".equals(get(key)); }

    int id(String key) {
        try { return Integer.parseInt(get(key)); }
        catch (NumberFormatException ex) { return -1; }
    }

    void info(String text, boolean isWarning) {
        message = text;
        warning = isWarning;
        errorField = "";
    }

    boolean preservesInput() {
        switch (route) {
            case LOGIN: case FORM: case REVIEW: case REBASE: case PASSWORD:
            case FILTER: case INVITE: case CODE: case DECLINE:
            // A background change must not replace the view while a native
            // confirmation is open. Decisions are rechecked on the server.
            case WORK: case WORK_ITEM: return true;
            default: return false;
        }
    }
}
