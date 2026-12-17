package com.khacks.mobileapp

import android.app.Activity
import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@InvokeArg
class SessionArgs {
    lateinit var origin: String
    var token: String? = null
}

@TauriPlugin
class SessionPlugin(activity: Activity) : Plugin(activity) {
    private val storage = activity.getSharedPreferences("kama_sessions", Context.MODE_PRIVATE)
    private val alias = "kama_session_v1"

    private fun key(): SecretKey {
        val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        return keys.getKey(alias, null) as? SecretKey ?: KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore"
        ).apply {
            init(KeyGenParameterSpec.Builder(
                alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            ).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        }.generateKey()
    }

    @Command
    @Synchronized
    fun read(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(SessionArgs::class.java)
            val result = JSObject()
            storage.getString(args.origin, null)?.let { stored ->
                val bytes = Base64.decode(stored, Base64.NO_WRAP)
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, 12))
                cipher.updateAAD(args.origin.toByteArray())
                result.put("token", cipher.doFinal(bytes, 12, bytes.size - 12).decodeToString())
            }
            invoke.resolve(result)
        } catch (_: Exception) {
            invoke.reject("Could not open secure session storage")
        }
    }

    @Command
    @Synchronized
    fun write(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(SessionArgs::class.java)
            val editor = storage.edit()
            val token = args.token
            if (token == null) {
                editor.remove(args.origin)
            } else {
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.ENCRYPT_MODE, key())
                cipher.updateAAD(args.origin.toByteArray())
                val ciphertext = cipher.iv + cipher.doFinal(token.encodeToByteArray())
                editor.putString(args.origin, Base64.encodeToString(ciphertext, Base64.NO_WRAP))
            }
            check(editor.commit())
            invoke.resolve(JSObject())
        } catch (_: Exception) {
            invoke.reject("Could not save secure session storage")
        }
    }
}
