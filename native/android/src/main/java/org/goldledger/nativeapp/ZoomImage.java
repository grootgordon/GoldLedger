package org.goldledger.nativeapp;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Matrix;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import android.view.ViewConfiguration;

import androidx.appcompat.widget.AppCompatImageView;
import androidx.core.view.ViewCompat;

final class ZoomImage extends AppCompatImageView {
    private final Matrix transform = new Matrix();
    private final ScaleGestureDetector detector;
    private final int slop;
    private int width, height;
    private float scale = 1, x, y, previousX, previousY, originX, originY;
    private boolean dragged;

    public ZoomImage(Context context) {
        super(context);
        slop = ViewConfiguration.get(context).getScaledTouchSlop();
        setScaleType(ScaleType.MATRIX);
        setContentDescription("凭证预览。点按可以切换放大与还原。");
        setClickable(true);
        setFocusable(true);
        detector = new ScaleGestureDetector(context, new ScaleGestureDetector.SimpleOnScaleGestureListener() {
            @Override public boolean onScale(ScaleGestureDetector scale) {
                resize(scale.getScaleFactor(), scale.getFocusX(), scale.getFocusY());
                return true;
            }
        });
    }

    void show(Bitmap bitmap) {
        width = bitmap.getWidth();
        height = bitmap.getHeight();
        setImageBitmap(bitmap);
        apply();
    }

    @Override protected void onSizeChanged(int w, int h, int oldW, int oldH) {
        super.onSizeChanged(w, h, oldW, oldH);
        apply();
    }

    private void apply() {
        if (getWidth() <= 0 || getHeight() <= 0 || width <= 0 || height <= 0) return;
        float fit = Math.min(getWidth() / (float) width, getHeight() / (float) height) * scale;
        float dx = (getWidth() - width * fit) / 2f, dy = (getHeight() - height * fit) / 2f;
        x = dx >= 0 ? 0 : Math.max(dx, Math.min(-dx, x));
        y = dy >= 0 ? 0 : Math.max(dy, Math.min(-dy, y));
        transform.setScale(fit, fit);
        transform.postTranslate(dx + x, dy + y);
        setImageMatrix(transform);
    }

    private void resize(float factor, float focusX, float focusY) {
        float before = scale;
        scale = Math.max(1, Math.min(8, before * factor));
        float ratio = scale / before;
        x = x * ratio + (focusX - getWidth() / 2f) * (1 - ratio);
        y = y * ratio + (focusY - getHeight() / 2f) * (1 - ratio);
        apply();
    }

    private void describeZoom() {
        ViewCompat.setStateDescription(this, "当前缩放 " + Math.round(scale * 100) + "%");
    }

    void zoom(float factor) {
        resize(factor, getWidth() / 2f, getHeight() / 2f);
        describeZoom();
    }

    @Override public boolean performClick() {
        super.performClick();
        zoom(scale > 1 ? 1 / scale : 2);
        return true;
    }

    @Override public boolean onTouchEvent(MotionEvent event) {
        detector.onTouchEvent(event);
        float px = event.getX(), py = event.getY();
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                dragged = false;
                originX = px;
                originY = py;
                getParent().requestDisallowInterceptTouchEvent(scale > 1);
                break;
            case MotionEvent.ACTION_POINTER_DOWN:
                dragged = true;
                getParent().requestDisallowInterceptTouchEvent(true);
                break;
            case MotionEvent.ACTION_POINTER_UP:
                int keep = event.getActionIndex() == 0 ? 1 : 0;
                px = event.getX(keep);
                py = event.getY(keep);
                break;
            case MotionEvent.ACTION_MOVE:
                if (Math.abs(px - originX) > slop || Math.abs(py - originY) > slop) dragged = true;
                if (dragged && event.getPointerCount() == 1 && !detector.isInProgress()) {
                    x += px - previousX;
                    y += py - previousY;
                    apply();
                }
                break;
            case MotionEvent.ACTION_UP:
                if (!dragged) performClick();
                else describeZoom();
                getParent().requestDisallowInterceptTouchEvent(false);
                break;
            case MotionEvent.ACTION_CANCEL:
                getParent().requestDisallowInterceptTouchEvent(false);
                break;
            default: break;
        }
        previousX = px;
        previousY = py;
        return true;
    }
}
