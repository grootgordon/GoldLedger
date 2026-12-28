package org.goldledger.nativeapp;

import android.content.ContentResolver;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.net.Uri;

import androidx.exifinterface.media.ExifInterface;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;

import static org.goldledger.nativeapp.Values.*;

final class Photos {
    private Photos() {}
    static final int MAX_FILE = 10 * 1024 * 1024;
    static final int MAX_COUNT = 9;
    static final int MAX_PIXELS = 32_000_000;
    private static final String LENGTH_ERROR = "原图长度与单据不符，请联系管理账本的人核对";
    private static final String TYPE_ERROR = "原图类型与单据不符，请先核对凭证";

    static final class File {
        final byte[] bytes;
        final String mime;
        final Bitmap preview;

        File(byte[] bytes, String mime, Bitmap preview) {
            this.bytes = bytes;
            this.mime = mime;
            this.preview = preview;
        }

        String caption() {
            return mime.substring(6).toUpperCase(java.util.Locale.ROOT) + "  ·  "
                    + Math.max(1, (bytes.length + 1023) / 1024) + " KB";
        }
    }

    static List<File> load(ContentResolver resolver, List<Uri> uris, List<File> existing) {
        require(!uris.isEmpty() && uris.size() + existing.size() <= MAX_COUNT, "", "每次最多 9 张，请分批补图");
        List<File> result = new ArrayList<>(existing);
        try {
            for (Uri uri : uris) {
                require(uri != null && "content".equals(uri.getScheme()), "", "请用系统相册重新选择");
                try (InputStream in = resolver.openInputStream(uri)) {
                    require(in != null, "", "读取图片失败，请重新选择");
                    byte[] bytes = bounded(in, MAX_FILE);
                    for (File previous : result)
                        require(!java.util.Arrays.equals(previous.bytes, bytes), "", "有重复图片，请每张只选一次");
                    File image = decode(bytes, 360);
                    result.add(image);
                    require(payloadSize(result) <= Api.MAX_POST - 4096, "", "图片合计过大，请分批补图");
                }
            }
            return result;
        } catch (IOException | SecurityException ex) {
            throw new Invalid("", "无法读取所选照片，请确认照片已下载，或换一张");
        } catch (OutOfMemoryError ex) {
            throw new Invalid("", "设备内存不足，请一次只选一张");
        }
    }

    static long payloadSize(List<File> files) {
        long sum = 0;
        for (File image : files) sum += (image.bytes.length + 2L) / 3 * 4;
        return sum;
    }

    static byte[] bounded(InputStream in, int max) throws IOException {
        byte[] chunk = new byte[16384];
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        int n;
        while ((n = in.read(chunk)) != -1) {
            if (n == 0) throw new IOException("input stalled");
            if (n > max - out.size()) {
                if (max == MAX_FILE) throw new Invalid("", "每张原图不能超过 10 MB");
                throw new IOException("response too large");
            }
            out.write(chunk, 0, n);
        }
        return out.toByteArray();
    }

    static File original(String data, int expectedChars) {
        require(data.length() == expectedChars, "", LENGTH_ERROR);
        int comma = data.indexOf(',');
        require(comma > 0 && comma < 64 && data.substring(0, comma).matches("data:image/(png|jpeg|webp);base64")
                && data.length() <= 14_000_000, "", "原图格式无法识别");
        String mime = data.substring(5, comma - ";base64".length());
        capacity(mime, expectedChars);
        byte[] bytes;
        try {
            bytes = Base64.getDecoder().decode(data.substring(comma + 1));
        } catch (IllegalArgumentException ex) {
            throw new Invalid("", "原图格式无法识别");
        }
        return stored(bytes, mime, expectedChars);
    }

    // A data URL in the ledger includes Base64 padding, so its length identifies a
    // range of up to three byte lengths. No unbounded allocation for chunked streams.
    static int capacity(String mime, int expectedChars) {
        require("image/png".equals(mime) || "image/jpeg".equals(mime) || "image/webp".equals(mime),
                "", TYPE_ERROR);
        require(expectedChars > 0 && expectedChars <= 14_000_000, "", LENGTH_ERROR);
        int encoded = expectedChars - ("data:" + mime + ";base64,").length();
        require(encoded > 0 && encoded % 4 == 0 && encoded <= (MAX_FILE + 2) / 3 * 4, "", LENGTH_ERROR);
        return encoded / 4 * 3;
    }

    static File binary(InputStream in, String mime, long length, int expectedChars) throws IOException {
        int limit = capacity(mime, expectedChars);
        require(length == -1 || (length >= limit - 2L && length <= limit && length <= MAX_FILE),
                "", LENGTH_ERROR);
        byte[] bytes = new byte[length < 0 ? Math.min(MAX_FILE, limit) : (int) length];
        int used = 0;
        while (used < bytes.length) {
            int n = in.read(bytes, used, bytes.length - used);
            if (n < 0) break;
            if (n == 0) throw new IOException();
            used += n;
        }
        require((length == -1 || used == length) && in.read() == -1, "", LENGTH_ERROR);
        return stored(used == bytes.length ? bytes : java.util.Arrays.copyOf(bytes, used), mime, expectedChars);
    }

    private static File stored(byte[] bytes, String mime, int expectedChars) {
        require(bytes.length > 0 && bytes.length <= MAX_FILE &&
                (bytes.length + 2) / 3 * 3 == capacity(mime, expectedChars), "", LENGTH_ERROR);
        File picture = decode(bytes, 2048, true);
        require(picture.mime.equals(mime), "", TYPE_ERROR);
        return picture;
    }

    static File decode(byte[] bytes, int maxSide) {
        return decode(bytes, maxSide, false);
    }

    static void checkStatic(byte[] bytes, String mime) {
        if ("image/jpeg".equals(mime)) {
            require(bytes.length >= 4 && bytes[bytes.length - 2] == (byte) 0xff
                    && bytes[bytes.length - 1] == (byte) 0xd9, "", "照片不完整，请重新选择");
            return;
        }
        boolean png = "image/png".equals(mime);
        ByteBuffer data = ByteBuffer.wrap(bytes).order(png ? ByteOrder.BIG_ENDIAN : ByteOrder.LITTLE_ENDIAN);
        int offset = png ? 8 : 12, header = png ? 12 : 8;
        String broken = "图片不完整，请重新选择";
        if (!png) require(bytes.length >= 20 && data.getInt(4) == bytes.length - 8, "", broken);
        for (int i = 0; i < 32768 && offset <= bytes.length - header; i++) {
            int size = data.getInt(png ? offset : offset + 4);
            require(size >= 0 && size <= bytes.length - offset - header, "", broken);
            String chunk = new String(bytes, png ? offset + 4 : offset, 4, java.nio.charset.StandardCharsets.US_ASCII);
            require(!chunk.equals("acTL") && !chunk.equals("ANIM") && !chunk.equals("ANMF")
                    && !(chunk.equals("VP8X") && size > 0 && (bytes[offset + 8] & 2) != 0),
                    "", "不支持动图，请选择一张静态照片");
            offset += size + header + (png ? 0 : size % 2);
            if (png && chunk.equals("IEND")) {
                require(size == 0 && offset == bytes.length, "", broken);
                return;
            }
            if (!png && offset == bytes.length) return;
        }
        throw new Invalid("", broken);
    }

    private static File decode(byte[] bytes, int maxSide, boolean stored) {
        require(bytes.length > 0 && bytes.length <= MAX_FILE, "", "请选不超过 10 MB 的原图");
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, opts);
        String mime = opts.outMimeType;
        int width = opts.outWidth, height = opts.outHeight;
        require(("image/png".equals(mime) || "image/jpeg".equals(mime) || "image/webp".equals(mime))
                        && width > 0 && height > 0, "", "请选择静态 JPEG、PNG 或 WebP 照片");
        if (stored)
            require(width <= 32768 && height <= 32768 && (long) width * height <= 128_000_000L,
                    "", "存量原图过大，本机无法预览，请在其他设备核对");
        else {
            require(width <= 8192 && height <= 8192 && (long) width * height <= MAX_PIXELS, "",
                    "图片尺寸过大，请选择边长 8192 像素以内、总像素不超过 3200 万的原图");
            checkStatic(bytes, mime);
        }
        opts.inJustDecodeBounds = false;
        opts.inSampleSize = 1;
        while (Math.max(width, height) / opts.inSampleSize > maxSide) opts.inSampleSize *= 2;
        Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, opts);
        require(bitmap != null, "", "图片损坏，请换一张");
        try {
            ExifInterface exif = new ExifInterface(new ByteArrayInputStream(bytes));
            if (exif.isFlipped() || exif.getRotationDegrees() != 0) {
                Matrix matrix = new Matrix();
                if (exif.isFlipped()) matrix.postScale(-1f, 1f);
                matrix.postRotate(exif.getRotationDegrees());
                bitmap = Bitmap.createBitmap(bitmap, 0, 0, bitmap.getWidth(), bitmap.getHeight(), matrix, true);
            }
        } catch (IOException ignored) {
            // EXIF is optional. Always send the unmodified source bytes.
        }
        return new File(bytes, mime, bitmap);
    }
}
