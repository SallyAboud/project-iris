package org.nour.app;
import android.security.keystore.*;
import java.security.KeyStore;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import java.util.Base64;
import android.content.SharedPreferences;

// Only an opted-in wearer refresh token can be restored, bound to the server.
final class Vault {
 static final String ALIAS="nourVoiceSession";
 static synchronized String access(Main owner,String slot,String value){
   SharedPreferences pref=owner.getSharedPreferences("voice",0);
   String name=slot+owner.origin;
   try{
     if("".equals(value)){pref.edit().remove(name).apply();return "";}
     if(value==null&&!pref.contains(name))return "";
     KeyStore store=KeyStore.getInstance("AndroidKeyStore");store.load(null);
     if(!store.containsAlias(ALIAS)){
       KeyGenerator gen=KeyGenerator.getInstance("AES","AndroidKeyStore");
       gen.init(new KeyGenParameterSpec.Builder(ALIAS,3).setBlockModes("GCM").setEncryptionPaddings("NoPadding").build());
       gen.generateKey();
     }
     SecretKey key=(SecretKey)store.getKey(ALIAS,null);
     Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
     if(value!=null){
       cipher.init(Cipher.ENCRYPT_MODE,key);cipher.updateAAD(name.getBytes("UTF-8"));
       String payload=Base64.getEncoder().encodeToString(cipher.getIV())+":"+Base64.getEncoder().encodeToString(cipher.doFinal(value.getBytes("UTF-8")));
       pref.edit().putString(name,payload).apply();return "saved";
     }
     String[] fields=pref.getString(name,"").split(":");
     cipher.init(Cipher.DECRYPT_MODE,key,new GCMParameterSpec(128,Base64.getDecoder().decode(fields[0])));
     cipher.updateAAD(name.getBytes("UTF-8"));
     return new String(cipher.doFinal(Base64.getDecoder().decode(fields[1])),"UTF-8");
   }catch(Exception e){return "";}
 }
}
