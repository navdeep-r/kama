package com.khacks.mobileapp

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.util.Base64
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.util.UUID

@InvokeArg
class ExportArgs {
    lateinit var name: String
    lateinit var data: String
    var share: Boolean = false

    fun mediaType(): String = when {
        name.matches(Regex("kama-statement-[0-9]+\\.pdf")) -> "application/pdf"
        name.matches(Regex("kama-statement-[0-9]+\\.csv")) -> "text/csv"
        name == "kama-payment.png" -> "image/png"
        name == "kama-receipt.txt" -> "text/plain"
        else -> throw IllegalArgumentException("Unsupported export file")
    }

    fun bytes(): ByteArray = Base64.decode(data, Base64.NO_WRAP)
}

@TauriPlugin
class ExportPlugin(private val activity: Activity) : Plugin(activity) {
    @Command
    fun export(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(ExportArgs::class.java)
            val mediaType = args.mediaType()
            if (args.share) {
                val directory = File(activity.cacheDir, "bank-exports").apply { mkdirs() }
                val now = System.currentTimeMillis()
                directory.listFiles()?.filter { now - it.lastModified() > 3_600_000 }
                    ?.forEach { it.deleteRecursively() }
                val shareDirectory = File(directory, UUID.randomUUID().toString())
                check(shareDirectory.mkdir())
                val file = File(shareDirectory, args.name)
                file.writeBytes(args.bytes())
                val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
                val send = Intent(Intent.ACTION_SEND).apply {
                    type = mediaType
                    putExtra(Intent.EXTRA_STREAM, uri)
                    clipData = ClipData.newRawUri(args.name, uri)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                activity.startActivity(Intent.createChooser(send, "Share Kama file"))
                invoke.resolve(JSObject())
            } else {
                val picker = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    type = mediaType
                    addCategory(Intent.CATEGORY_OPENABLE)
                    putExtra(Intent.EXTRA_TITLE, args.name)
                }
                startActivityForResult(invoke, picker, "saveResult")
            }
        } catch (_: Exception) {
            invoke.reject("Could not export the Kama file")
        }
    }

    @ActivityCallback
    private fun saveResult(invoke: Invoke, result: ActivityResult) {
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) {
            invoke.resolve(JSObject())
            return
        }
        try {
            val args = invoke.parseArgs(ExportArgs::class.java)
            val stream = checkNotNull(activity.contentResolver.openOutputStream(uri))
            stream.use { it.write(args.bytes()) }
            invoke.resolve(JSObject())
        } catch (_: Exception) {
            invoke.reject("Could not save the Kama file")
        }
    }
}
