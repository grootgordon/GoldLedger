package org.goldledger.nativeapp;

import android.content.Context;
import android.text.TextUtils;
import android.util.TypedValue;

import com.google.android.material.textview.MaterialTextView;

import java.util.ArrayList;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Preserve the system text scale unless one complete number and unit cannot fit across the view. */
final class LedgerText extends MaterialTextView {
    private static final Pattern QUANTITY = Pattern.compile("-?[0-9]+(?:\\.[0-9]+)? (?:克|元(?:/克)?)");
    private final float preferred;
    private final float density;
    private ArrayList<String> quantities;

    public LedgerText(Context context) { this(context, 18); }

    LedgerText(Context context, int sp) {
        super(context);
        setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        preferred = getTextSize();
        density = getResources().getDisplayMetrics().density;
    }

    @Override protected void onTextChanged(CharSequence text, int start, int before, int count) {
        super.onTextChanged(text, start, before, count);
        quantities = null;
        if (text == null || (TextUtils.indexOf(text, '克') < 0 && TextUtils.indexOf(text, '元') < 0)) return;
        Matcher matcher = QUANTITY.matcher(text);
        while (matcher.find()) {
            if (quantities == null) quantities = new ArrayList<>();
            quantities.add(matcher.group());
        }
    }

    @Override protected void onMeasure(int widthSpec, int heightSpec) {
        float desired = preferred;
        int width = MeasureSpec.getSize(widthSpec) - getCompoundPaddingLeft() - getCompoundPaddingRight();
        if (quantities != null && MeasureSpec.getMode(widthSpec) != MeasureSpec.UNSPECIFIED && width > 0) {
            float longest = 0;
            for (String value : quantities) longest = Math.max(longest, getPaint().measureText(value));
            if (longest > 0) {
                float fit = (float) Math.floor((width - 4 * density) * getTextSize() / longest);
                desired = Math.min(preferred, Math.max(17 * density, fit));
            }
        }
        if (Math.abs(desired - getTextSize()) >= 1) setTextSize(TypedValue.COMPLEX_UNIT_PX, desired);
        super.onMeasure(widthSpec, heightSpec);
    }
}
