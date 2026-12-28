package org.goldledger.nativeapp;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

import static org.goldledger.nativeapp.Values.*;

/** Only the HTTPS origin, bearer token and outstanding receipt coordinates survive process death. */
final class Vault {
    private static final String PROVIDER = "AndroidKeyStore";
    static final String ALIAS = "ledger.session.v1";
    private static final byte[] CONTEXT = ALIAS.getBytes(StandardCharsets.US_ASCII);
    private final AtomicFile record;

    Vault(Context app) {
        record = new AtomicFile(new File(app.getNoBackupFilesDir(), ALIAS));
    }

    private static KeyStore store() throws Exception {
        KeyStore store = KeyStore.getInstance(PROVIDER);
        store.load(null);
        return store;
    }

    private static SecretKey key(boolean create) throws Exception {
        SecretKey stored = (SecretKey) store().getKey(ALIAS, null);
        if (stored != null) return stored;
        if (!create) throw new IOException();
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER);
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build());
        return generator.generateKey();
    }

    synchronized Api.Session read() throws Exception {
        // openRead restores an interrupted AtomicFile write before checking the base file.
        byte[] data;
        try (FileInputStream input = record.openRead()) {
            data = Photos.bounded(input, 4096);
        } catch (FileNotFoundException error) {
            File base = record.getBaseFile();
            if (base.exists() || new File(base.getPath() + ".bak").exists()
                    || new File(base.getPath() + ".new").exists()) throw error;
            return null;
        }
        if (data.length < 28) throw new IOException();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, data, 0, 12));
        cipher.updateAAD(CONTEXT);
        byte[] plain = cipher.doFinal(data, 12, data.length - 12);
        try {
            JSONObject json = new JSONObject(new String(plain, StandardCharsets.UTF_8));
            return new Api.Session(string(json, "origin"), string(json, "token"),
                    json.isNull("operation") ? null : string(json, "operation"),
                    json.optInt("revision", -1), BuildConfig.DEBUG);
        } finally {
            Arrays.fill(plain, (byte) 0);
        }
    }

    synchronized boolean save(Api.Session session) {
        FileOutputStream stream = null;
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key(true));
            cipher.updateAAD(CONTEXT);
            byte[] iv = cipher.getIV();
            if (iv.length != 12) return false;
            byte[] plain = obj("origin", session.origin, "token", session.token,
                    "operation", session.operation, "revision", session.previous).toString()
                    .getBytes(StandardCharsets.UTF_8);
            byte[] data;
            try { data = cipher.doFinal(plain); }
            finally { Arrays.fill(plain, (byte) 0); }
            stream = record.startWrite();
            stream.write(iv);
            stream.write(data);
            record.finishWrite(stream);
            stream = null;
            Api.Session restored = read();
            return restored != null && restored.token.equals(session.token)
                    && restored.origin.equals(session.origin)
                    && java.util.Objects.equals(restored.operation, session.operation)
                    && restored.previous == session.previous;
        } catch (Exception e) {
            if (stream != null) record.failWrite(stream);
            return false;
        }
    }

    synchronized boolean clear() {
        boolean removed;
        try {
            record.delete();
            File file = record.getBaseFile();
            removed = !file.exists() && !new File(file.getPath() + ".bak").exists()
                    && !new File(file.getPath() + ".new").exists();
        } catch (RuntimeException failure) {
            removed = false;
        }
        // Always attempt to remove the key, even if local file deletion failed.
        try {
            KeyStore keys = store();
            keys.deleteEntry(ALIAS);
            return removed && !keys.containsAlias(ALIAS);
        } catch (Exception failure) { return false; }
    }
}
