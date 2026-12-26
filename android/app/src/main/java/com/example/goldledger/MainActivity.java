package com.example.goldledger;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
public class MainActivity extends BridgeActivity {
    @Override public void onCreate(Bundle savedInstanceState){
        registerPlugin(GoldBackupPlugin.class);
        if (BuildConfig.ONLINE) registerPlugin(GoldSessionPlugin.class);
        registerPlugin(GoldDatePickerPlugin.class);
        registerPlugin(GoldChoicesPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
