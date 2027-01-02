// This file was auto-generated. Do not edit.

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      archive_stories: {
        Row: {
          body: string
          created_at: string
          edited_by_owner: boolean
          id: string
          introduction: string
          local_id: string
          object_name: string
          owner_id: string
          owner_name: string
          people: string[]
          places: string[]
          source_updated_at: string
          stock_image_path: string | null
          title: string
          told_at: string
          updated_at: string
        }
        Insert: {
          body: string
          created_at?: string
          edited_by_owner?: boolean
          id?: string
          introduction?: string
          local_id: string
          object_name: string
          owner_id?: string
          owner_name: string
          people?: string[]
          places?: string[]
          source_updated_at: string
          stock_image_path?: string | null
          title: string
          told_at: string
          updated_at?: string
        }
        Update: {
          body?: string
          created_at?: string
          edited_by_owner?: boolean
          id?: string
          introduction?: string
          local_id?: string
          object_name?: string
          owner_id?: string
          owner_name?: string
          people?: string[]
          places?: string[]
          source_updated_at?: string
          stock_image_path?: string | null
          title?: string
          told_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      archive_story_photos: {
        Row: {
          data_url: string
          story_id: string
        }
        Insert: {
          data_url: string
          story_id: string
        }
        Update: {
          data_url?: string
          story_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "archive_story_photos_story_id_fkey"
            columns: ["story_id"]
            isOneToOne: true
            referencedRelation: "archive_stories"
            referencedColumns: ["id"]
          },
        ]
      }
      archive_story_snapshots: {
        Row: {
          snapshot: Json
          story_id: string
        }
        Insert: {
          snapshot: Json
          story_id: string
        }
        Update: {
          snapshot?: Json
          story_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "archive_story_snapshots_story_id_fkey"
            columns: ["story_id"]
            isOneToOne: true
            referencedRelation: "archive_stories"
            referencedColumns: ["id"]
          },
        ]
      }
      story_contributions: {
        Row: {
          author_id: string
          body: string
          created_at: string
          id: string
          quote_withdrawn: boolean
          quoted_line: string | null
          story_id: string
          updated_at: string
        }
        Insert: {
          author_id?: string
          body: string
          created_at?: string
          id?: string
          quote_withdrawn?: boolean
          quoted_line?: string | null
          story_id: string
          updated_at?: string
        }
        Update: {
          author_id?: string
          body?: string
          created_at?: string
          id?: string
          quote_withdrawn?: boolean
          quoted_line?: string | null
          story_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "story_contributions_story_id_fkey"
            columns: ["story_id"]
            isOneToOne: false
            referencedRelation: "archive_stories"
            referencedColumns: ["id"]
          },
        ]
      }
      story_invites: {
        Row: {
          created_at: string
          expires_at: string
          id: string
          label: string
          story_id: string
          token_hash: string
          used_at: string | null
          used_by: string | null
        }
        Insert: {
          created_at?: string
          expires_at: string
          id?: string
          label?: string
          story_id: string
          token_hash: string
          used_at?: string | null
          used_by?: string | null
        }
        Update: {
          created_at?: string
          expires_at?: string
          id?: string
          label?: string
          story_id?: string
          token_hash?: string
          used_at?: string | null
          used_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "story_invites_story_id_fkey"
            columns: ["story_id"]
            isOneToOne: false
            referencedRelation: "archive_stories"
            referencedColumns: ["id"]
          },
        ]
      }
      story_members: {
        Row: {
          display_name: string
          joined_at: string
          relation: string
          story_id: string
          user_id: string
        }
        Insert: {
          display_name: string
          joined_at?: string
          relation?: string
          story_id: string
          user_id: string
        }
        Update: {
          display_name?: string
          joined_at?: string
          relation?: string
          story_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "story_members_story_id_fkey"
            columns: ["story_id"]
            isOneToOne: false
            referencedRelation: "archive_stories"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      accept_story_invite: {
        Args: { p_display_name: string; p_relation: string; p_token: string }
        Returns: {
          joined_story_id: string
          outcome: string
        }[]
      }
      create_story_invite: {
        Args: { p_label: string; p_story_id: string }
        Returns: {
          expires_at: string
          invite_id: string
          token: string
        }[]
      }
      peek_story_invite: {
        Args: { p_token: string }
        Returns: {
          expires_at: string
          label: string
          object_name: string
          owner_name: string
        }[]
      }
      save_archive_story: {
        Args: {
          p_base_version: string
          p_body: string
          p_edited_by_owner: boolean
          p_introduction: string
          p_local_id: string
          p_object_name: string
          p_owner_name: string
          p_people: string[]
          p_photo: string
          p_places: string[]
          p_snapshot: Json
          p_source_updated_at: string
          p_stock_image_path: string
          p_title: string
          p_told_at: string
        }
        Returns: string
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalAmplify">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
